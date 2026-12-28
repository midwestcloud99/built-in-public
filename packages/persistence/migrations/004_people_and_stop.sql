-- People, invitations and the stop switch (docs/adr/0002-people-and-stop.md).

-- One row per organization. Once a stop or suspension is saved, nothing allowed before it can still be saved (see lock_organization).
CREATE TABLE platform_state (
  tenant_id uuid PRIMARY KEY REFERENCES organization, stopped boolean NOT NULL DEFAULT false, stopped_by uuid,
  reason text, changed_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, stopped_by) REFERENCES membership (tenant_id, user_id));
INSERT INTO platform_state (tenant_id) SELECT id FROM organization;
CREATE FUNCTION add_platform_state() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
  BEGIN INSERT INTO platform_state (tenant_id) VALUES (NEW.id); RETURN NULL; END $$;
CREATE TRIGGER organization_state AFTER INSERT ON organization FOR EACH ROW EXECUTE FUNCTION add_platform_state();

ALTER TABLE membership DROP CONSTRAINT membership_status_check;
ALTER TABLE membership ADD CONSTRAINT membership_status_check CHECK (status IN ('invited','active','suspended'));
CREATE TRIGGER membership_role_changed AFTER UPDATE OF role ON membership FOR EACH ROW WHEN (NEW.role <> OLD.role) EXECUTE FUNCTION end_sessions_on_suspension();

-- An invited person has a user and an 'invited' membership from the start, so decisions about them have an actor.
CREATE TABLE invitation (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, user_id uuid NOT NULL, token_hash text NOT NULL UNIQUE, created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL, used_at timestamptz, revoked_at timestamptz,
  CHECK (expires_at <= created_at + interval '7 days'),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES membership (tenant_id, user_id));
CREATE UNIQUE INDEX one_open_invitation ON invitation (user_id) WHERE used_at IS NULL AND revoked_at IS NULL;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['platform_state','invitation'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant())', t);
  END LOOP; END $$;

-- Work shares its organization's lock until it is saved; a stop or a change to people takes it alone. Waiters are served in
-- order, so a stream of new work cannot keep a stop waiting (row locks would allow that). Take it before any row lock.
-- Ordinary work gives up after 2 seconds, so one busy organization cannot use up every connection.
CREATE FUNCTION lock_organization(p_alone boolean) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DECLARE v_key bigint := hashtextextended(current_tenant()::text, 7402);
  BEGIN
    IF v_key IS NULL THEN RAISE 'No organization is set'; END IF;
    IF p_alone THEN PERFORM pg_advisory_xact_lock(v_key);
    ELSE
      PERFORM set_config('lock_timeout', '2000', true);
      PERFORM pg_advisory_xact_lock_shared(v_key);
      PERFORM set_config('lock_timeout', '0', true);
    END IF;
  END $$;
-- The caller's current role (null unless active) and the stop switch. 'read' takes no lock, 'act' shares it, 'change' takes it alone.
CREATE FUNCTION hold_access(p_user uuid, p_mode text) RETURNS TABLE (role text, stopped boolean, stopped_by uuid)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  #variable_conflict use_column
  BEGIN
    IF p_mode NOT IN ('read','act','change') THEN RAISE 'Unknown mode %', p_mode; END IF;
    IF p_mode <> 'read' THEN PERFORM lock_organization(p_mode = 'change'); END IF;
    -- A new statement, so it sees whatever was saved while the lock was waiting.
    RETURN QUERY SELECT (SELECT m.role FROM membership m JOIN app_user u ON u.id = m.user_id
        WHERE m.user_id = p_user AND m.tenant_id = current_tenant() AND m.status = 'active' AND u.status = 'active'), s.stopped, s.stopped_by
      FROM (VALUES (1)) one LEFT JOIN platform_state s ON s.tenant_id = current_tenant();
  END $$;
CREATE FUNCTION set_stopped(p_stopped boolean, p_by uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN
    PERFORM lock_organization(true);
    UPDATE platform_state SET stopped = p_stopped, stopped_by = CASE WHEN p_stopped THEN p_by END, reason = p_reason, changed_at = now() WHERE tenant_id = current_tenant();
    IF NOT FOUND THEN RAISE 'This organization has no stop switch'; END IF;
  END $$;

-- Returns the invited person's ID, or null when the address belongs to someone who cannot be invited.
-- Inviting again replaces the old link. A suspended person returns this way too: new link, new password, nothing restored.
CREATE FUNCTION invite_member(p_invitation uuid, p_email text, p_name text, p_role text, p_hash text, p_hours int, p_by uuid) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DECLARE v_user uuid;
  BEGIN
    PERFORM lock_organization(true);
    INSERT INTO app_user (id, email, name, password_hash) VALUES (gen_random_uuid(), lower(p_email), p_name, 'invited') ON CONFLICT (email) DO NOTHING RETURNING id INTO v_user;
    IF v_user IS NOT NULL THEN INSERT INTO membership (tenant_id, user_id, role, status) VALUES (current_tenant(), v_user, p_role, 'invited');
    ELSE
      SELECT u.id INTO v_user FROM app_user u JOIN membership m ON m.user_id = u.id WHERE u.email = lower(p_email) AND u.status = 'active' AND m.tenant_id = current_tenant() AND m.status <> 'active' FOR UPDATE OF u;
      IF v_user IS NULL THEN RETURN NULL; END IF;
      UPDATE app_user SET password_hash = 'invited' WHERE id = v_user;
      UPDATE membership SET role = p_role, status = 'invited' WHERE user_id = v_user;
      UPDATE invitation SET revoked_at = now() WHERE user_id = v_user AND used_at IS NULL AND revoked_at IS NULL;
    END IF;
    INSERT INTO invitation (id, tenant_id, user_id, token_hash, created_by, expires_at) VALUES (p_invitation, current_tenant(), v_user, p_hash, p_by, now() + p_hours * interval '1 hour');
    RETURN v_user;
  END $$;

-- Before sign-in there is no organization. The link's secret is the only way to learn which one it belongs to.
-- Used, withdrawn and expired links are the same as unknown ones.
CREATE FUNCTION find_invitation(p_hash text) RETURNS TABLE (id uuid, tenant_id uuid, user_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$ SELECT i.id, i.tenant_id, i.user_id FROM invitation i WHERE i.token_hash = p_hash AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now() $$;
CREATE FUNCTION accept_invitation(p_hash text, p_password_hash text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DECLARE v_user uuid;
  BEGIN
    UPDATE invitation SET used_at = now() WHERE token_hash = p_hash AND tenant_id = current_tenant() AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now() RETURNING user_id INTO v_user;
    IF v_user IS NULL THEN RETURN false; END IF;
    UPDATE app_user SET password_hash = p_password_hash WHERE id = v_user;
    UPDATE membership SET status = 'active' WHERE user_id = v_user AND tenant_id = current_tenant() AND status = 'invited';
    IF NOT FOUND THEN RAISE 'This person is no longer invited'; END IF;
    RETURN true;
  END $$;

-- Null keeps the current role. Returns 'ok', 'not_found' or 'last_admin'. It cannot make anyone active: only accepting an invitation does.
CREATE FUNCTION set_membership(p_user uuid, p_role text, p_suspend boolean) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DECLARE v membership;
  BEGIN
    PERFORM lock_organization(true);
    PERFORM 1 FROM app_user u JOIN membership m ON m.user_id = u.id WHERE u.id = p_user AND m.tenant_id = current_tenant() FOR UPDATE OF u;
    SELECT * INTO v FROM membership m WHERE m.user_id = p_user AND m.tenant_id = current_tenant() FOR UPDATE;
    IF NOT FOUND THEN RETURN 'not_found'; END IF;
    IF v.role = 'admin' AND v.status = 'active' AND (coalesce(p_role, v.role) <> 'admin' OR p_suspend)
      AND NOT EXISTS (SELECT 1 FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.tenant_id = v.tenant_id AND m.user_id <> p_user AND m.role = 'admin' AND m.status = 'active' AND u.status = 'active')
      THEN RETURN 'last_admin'; END IF;
    UPDATE membership SET role = coalesce(p_role, role), status = CASE WHEN p_suspend THEN 'suspended' ELSE status END WHERE user_id = p_user AND tenant_id = v.tenant_id;
    IF p_suspend THEN UPDATE invitation SET revoked_at = now() WHERE user_id = p_user AND used_at IS NULL AND revoked_at IS NULL; END IF;
    RETURN 'ok';
  END $$;

REVOKE ALL ON FUNCTION add_platform_state(), lock_organization(boolean), set_stopped(boolean, uuid, text), hold_access(uuid, text), invite_member(uuid, text, text, text, text, int, uuid), find_invitation(text), accept_invitation(text, text), set_membership(uuid, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hold_access(uuid, text) TO platform_api, platform_worker;
GRANT EXECUTE ON FUNCTION set_stopped(boolean, uuid, text), invite_member(uuid, text, text, text, text, int, uuid), find_invitation(text), accept_invitation(text, text), set_membership(uuid, text, boolean) TO platform_api;
GRANT SELECT ON platform_state TO platform_api;
GRANT SELECT (email) ON app_user TO platform_api;
-- A job put back because its organization was busy does not use up an attempt.
GRANT UPDATE (attempts) ON outbox TO platform_worker;
GRANT SELECT (id, tenant_id, user_id, created_by, created_at, expires_at, used_at, revoked_at) ON invitation TO platform_api;

-- Existing organizations get a new policy version that lets admins manage people. Older versions stay as they were.
WITH old AS (UPDATE policy_version SET active = false WHERE active AND jsonb_typeof(rules->'allow') = 'object' AND NOT rules->'allow' ? 'membership.invite' RETURNING tenant_id, rules)
INSERT INTO policy_version (tenant_id, version, rules, active)
  SELECT o.tenant_id, (SELECT max(version) + 1 FROM policy_version p WHERE p.tenant_id = o.tenant_id),
    jsonb_set(o.rules, '{allow}', o.rules->'allow' || '{"membership.invite":["admin"],"membership.change":["admin"]}'), false FROM old o;
UPDATE policy_version p SET active = true WHERE NOT EXISTS (SELECT 1 FROM policy_version a WHERE a.tenant_id = p.tenant_id AND a.active)
  AND p.rules->'allow' ? 'membership.invite' AND p.version = (SELECT max(version) FROM policy_version m WHERE m.tenant_id = p.tenant_id);
