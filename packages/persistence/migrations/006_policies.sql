-- Policies people can draft, activate and restore (docs/adr/0003-policies.md).
ALTER TABLE policy_version
  ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  ADD COLUMN note text, ADD COLUMN based_on int,
  ADD COLUMN author_id uuid, ADD COLUMN approver_id uuid, -- Null means it came with the platform.
  ADD COLUMN activated_at timestamptz, -- The latest time. Null means never: still a draft.
  ADD FOREIGN KEY (tenant_id, author_id) REFERENCES membership (tenant_id, user_id),
  ADD FOREIGN KEY (tenant_id, approver_id) REFERENCES membership (tenant_id, user_id);
UPDATE policy_version SET activated_at = created_at; -- Until now a version was only ever stored as the active one.
CREATE FUNCTION mark_activated() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.activated_at := now(); RETURN NEW; END $$;
CREATE TRIGGER policy_activated BEFORE INSERT OR UPDATE OF active ON policy_version FOR EACH ROW WHEN (NEW.active) EXECUTE FUNCTION mark_activated();

-- Rules never change after this, so what was approved is what runs.
CREATE FUNCTION draft_policy(p_id uuid, p_rules jsonb, p_note text, p_based_on int, p_by uuid) RETURNS int
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DECLARE v int;
  BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(current_tenant()::text, 7403)); -- One new number at a time.
    INSERT INTO policy_version (id, tenant_id, version, rules, note, based_on, author_id)
      SELECT p_id, current_tenant(), coalesce(max(version), 0) + 1, p_rules, p_note, p_based_on, p_by FROM policy_version WHERE tenant_id = current_tenant()
      RETURNING version INTO v;
    RETURN v;
  END $$;
CREATE FUNCTION activate_policy(p_id uuid, p_by uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN
    PERFORM lock_organization(true); -- Work saved after this follows the new policy.
    UPDATE policy_version SET active = false WHERE tenant_id = current_tenant() AND active;
    UPDATE policy_version SET active = true, approver_id = p_by WHERE id = p_id AND tenant_id = current_tenant() AND author_id IS DISTINCT FROM p_by;
    IF NOT FOUND THEN RAISE 'No such policy, or its author tried to activate it'; END IF;
  END $$;
REVOKE ALL ON FUNCTION draft_policy(uuid, jsonb, text, int, uuid), activate_policy(uuid, uuid), mark_activated() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION draft_policy(uuid, jsonb, text, int, uuid), activate_policy(uuid, uuid) TO platform_api;

-- Existing organizations get a new version that lets admins draft and reviewers activate. The version before stays as it was.
DO $$ DECLARE p policy_version; BEGIN
  FOR p IN SELECT * FROM policy_version WHERE active AND jsonb_typeof(rules->'allow') = 'object' AND NOT rules->'allow' ? 'policy.draft' LOOP
    UPDATE policy_version SET active = false WHERE id = p.id;
    INSERT INTO policy_version (tenant_id, version, rules, active, note, based_on)
      SELECT p.tenant_id, max(version) + 1, jsonb_set(p.rules, '{allow}', p.rules->'allow' || '{"policy.draft":["admin"],"policy.activate":["reviewer"]}'), true, 'Platform update: policies can be drafted and activated', p.version
      FROM policy_version WHERE tenant_id = p.tenant_id;
  END LOOP; END $$;
