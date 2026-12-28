-- The agent register: versions that are withdrawn, and who can answer for an agent (docs/adr/0006-agent-register.md).

-- withdrawn: waiting when the agent was suspended, so it and its test results can no longer be used.
ALTER TABLE agent_version DROP CONSTRAINT agent_version_status_check, ADD CONSTRAINT agent_version_status_check CHECK (status IN ('candidate','active','suspended','replaced','withdrawn'));
ALTER TABLE agent_version DROP CONSTRAINT agent_version_check3, ADD CONSTRAINT agent_version_approved CHECK (status IN ('candidate','withdrawn') OR approver_id IS NOT NULL);

CREATE OR REPLACE FUNCTION suspend_agent(p_agent uuid, p_reason text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN
    PERFORM lock_organization(true);
    UPDATE agent_version SET status = 'suspended', suspended_reason = p_reason WHERE agent_id = p_agent AND tenant_id = current_tenant() AND status = 'active';
    IF NOT FOUND THEN RETURN false; END IF;
    UPDATE agent_version SET status = 'withdrawn' WHERE agent_id = p_agent AND tenant_id = current_tenant() AND status = 'candidate';
    RETURN true;
  END $$;
-- Agents suspended before this migration: whatever was registered before the suspended version was activated or while it ran.
UPDATE agent_version c SET status = 'withdrawn' WHERE c.status = 'candidate'
  AND (SELECT v.status FROM agent_version v WHERE v.agent_id = c.agent_id AND v.activated_at IS NOT NULL ORDER BY v.activated_at DESC LIMIT 1) = 'suspended';

-- Someone who can answer for an agent: active, and in a role that may register one.
CREATE FUNCTION can_own_agents(p_user uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.tenant_id = current_tenant() AND m.user_id = p_user AND m.status = 'active' AND u.status = 'active'
    AND coalesce((SELECT p.rules->'allow'->'agent.register' ? m.role FROM policy_version p WHERE p.tenant_id = current_tenant() AND p.active), true)) $$;
CREATE OR REPLACE FUNCTION take_agent(p_agent uuid, p_by uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN
    UPDATE agent a SET owner_id = p_by WHERE a.id = p_agent AND a.tenant_id = current_tenant() AND NOT can_own_agents(a.owner_id);
    RETURN FOUND;
  END $$;
REVOKE ALL ON FUNCTION can_own_agents(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION can_own_agents(uuid) TO platform_api, platform_worker;
