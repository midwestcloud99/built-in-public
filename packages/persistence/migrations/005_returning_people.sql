-- People who come back: a returning person gets a new account, and the old one is retired.

-- A person who comes back gets a new identity. Whoever holds the new link must not become the old person or inherit their history.
-- The old account is retired: it keeps its name and records, and frees its address.
ALTER TABLE app_user ADD COLUMN retired_at timestamptz;
ALTER TABLE app_user DROP CONSTRAINT app_user_email_key;
CREATE UNIQUE INDEX app_user_email_in_use ON app_user (email) WHERE retired_at IS NULL;
GRANT SELECT (retired_at) ON app_user TO platform_api;
CREATE OR REPLACE FUNCTION find_login(p_email text) RETURNS TABLE (user_id uuid, password_hash text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u.id, u.password_hash FROM app_user u JOIN membership m ON m.user_id = u.id
  WHERE u.email = lower(p_email) AND u.retired_at IS NULL AND u.status = 'active' AND m.status = 'active' $$;

-- A busy organization has its own error code, so it cannot be confused with a lock a module failed to get.
CREATE OR REPLACE FUNCTION lock_organization(p_alone boolean) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DECLARE v_key bigint := hashtextextended(current_tenant()::text, 7402);
  BEGIN
    IF v_key IS NULL THEN RAISE 'No organization is set'; END IF;
    IF p_alone THEN PERFORM pg_advisory_xact_lock(v_key); RETURN; END IF;
    BEGIN
      PERFORM set_config('lock_timeout', '2000', true);
      PERFORM pg_advisory_xact_lock_shared(v_key);
      PERFORM set_config('lock_timeout', '0', true);
    EXCEPTION WHEN lock_not_available THEN RAISE EXCEPTION 'The organization is busy' USING ERRCODE = 'PB001';
    END;
  END $$;

-- Returns the invited person's ID, or null when the address belongs to someone who cannot be invited.
CREATE OR REPLACE FUNCTION invite_member(p_invitation uuid, p_email text, p_name text, p_role text, p_hash text, p_hours int, p_by uuid) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DECLARE v_user uuid; v_account text; v_status text;
  BEGIN
    PERFORM lock_organization(true);
    SELECT u.id, u.status, m.status INTO v_user, v_account, v_status FROM app_user u JOIN membership m ON m.user_id = u.id
      WHERE u.email = lower(p_email) AND u.retired_at IS NULL AND m.tenant_id = current_tenant() FOR UPDATE OF u;
    IF v_account <> 'active' OR v_status = 'active' THEN RETURN NULL; END IF;
    IF v_status = 'suspended' THEN UPDATE app_user SET retired_at = now() WHERE id = v_user; v_user := NULL; END IF;
    IF v_user IS NOT NULL THEN -- Invited and not yet accepted: the newer link replaces the older one.
      UPDATE app_user SET name = p_name WHERE id = v_user;
      UPDATE membership SET role = p_role WHERE user_id = v_user;
      UPDATE invitation SET revoked_at = now() WHERE user_id = v_user AND used_at IS NULL AND revoked_at IS NULL;
    ELSE
      INSERT INTO app_user (id, email, name, password_hash) VALUES (gen_random_uuid(), lower(p_email), p_name, 'invited') ON CONFLICT DO NOTHING RETURNING id INTO v_user;
      IF v_user IS NULL THEN RETURN NULL; END IF;
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES (current_tenant(), v_user, p_role, 'invited');
    END IF;
    INSERT INTO invitation (id, tenant_id, user_id, token_hash, created_by, expires_at) VALUES (p_invitation, current_tenant(), v_user, p_hash, p_by, now() + p_hours * interval '1 hour');
    RETURN v_user;
  END $$;

-- Withdrawing an invitation nobody accepted frees the address, for this organization or another.
CREATE FUNCTION retire_withdrawn() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN UPDATE app_user SET retired_at = now() WHERE id = NEW.user_id AND retired_at IS NULL; RETURN NULL; END $$;
REVOKE ALL ON FUNCTION retire_withdrawn() FROM PUBLIC;
CREATE TRIGGER invitation_withdrawn AFTER UPDATE OF status ON membership FOR EACH ROW WHEN (OLD.status = 'invited' AND NEW.status = 'suspended') EXECUTE FUNCTION retire_withdrawn();
