-- The agent register (docs/adr/0006-agent-register.md). It records and approves agents; nothing here runs one.
CREATE TABLE agent (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES organization, name text NOT NULL, owner_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (tenant_id, id), UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES membership (tenant_id, user_id));
CREATE TABLE agent_version (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, agent_id uuid NOT NULL, version int NOT NULL, author_id uuid NOT NULL,
  spec jsonb NOT NULL, hash text NOT NULL, -- Never changes after this. A different agent is a new version.
  status text NOT NULL DEFAULT 'candidate' CHECK (status IN ('candidate','active','suspended','replaced')),
  risk_approver_id uuid, risk_evaluation_id uuid, -- A risk approval counts only for the test results it was given on.
  approver_id uuid, activated_at timestamptz, suspended_reason text, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id), UNIQUE (agent_id, version),
  CHECK (author_id <> approver_id), CHECK (author_id <> risk_approver_id), CHECK (risk_approver_id <> approver_id),
  CHECK (status = 'candidate' OR approver_id IS NOT NULL),
  FOREIGN KEY (tenant_id, agent_id) REFERENCES agent (tenant_id, id),
  FOREIGN KEY (tenant_id, author_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, approver_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, risk_approver_id) REFERENCES membership (tenant_id, user_id));
CREATE UNIQUE INDEX one_active_version ON agent_version (agent_id) WHERE status = 'active';
CREATE TABLE agent_evaluation (
  id uuid PRIMARY KEY, seq bigint GENERATED ALWAYS AS IDENTITY, tenant_id uuid NOT NULL, version_id uuid NOT NULL, recorded_by uuid NOT NULL,
  critical_passed int NOT NULL, quality_passed int NOT NULL, passed boolean NOT NULL, limitations text NOT NULL, evidence text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, version_id) REFERENCES agent_version (tenant_id, id),
  FOREIGN KEY (tenant_id, recorded_by) REFERENCES membership (tenant_id, user_id));
CREATE INDEX ON agent_evaluation (version_id, seq);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['agent','agent_version','agent_evaluation'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant())', t);
  END LOOP; END $$;
GRANT SELECT ON agent, agent_version, agent_evaluation TO platform_api, platform_worker;
GRANT INSERT ON agent_evaluation TO platform_api;

-- A null agent means a new one. Returns null if the name is taken or the organization has 100 agents, so the list always shows them all.
CREATE FUNCTION register_agent_version(p_agent uuid, p_name text, p_id uuid, p_spec jsonb, p_hash text, p_by uuid) RETURNS TABLE (agent_id uuid, version int)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  #variable_conflict use_column
  DECLARE v_agent uuid := p_agent;
  BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(current_tenant()::text, 7404)); -- One registration at a time.
    IF v_agent IS NULL THEN
      INSERT INTO agent (id, tenant_id, name, owner_id) SELECT gen_random_uuid(), current_tenant(), p_name, p_by
        WHERE (SELECT count(*) FROM agent a WHERE a.tenant_id = current_tenant()) < 100 ON CONFLICT DO NOTHING RETURNING id INTO v_agent;
      IF v_agent IS NULL THEN RETURN; END IF;
    END IF;
    RETURN QUERY INSERT INTO agent_version (id, tenant_id, agent_id, version, author_id, spec, hash)
      SELECT p_id, current_tenant(), v_agent, coalesce((SELECT max(x.version) FROM agent_version x WHERE x.agent_id = v_agent), 0) + 1, p_by, p_spec, p_hash
      RETURNING agent_version.agent_id, agent_version.version;
  END $$;
CREATE FUNCTION approve_agent_risk(p_version uuid, p_evaluation uuid, p_by uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN
    UPDATE agent_version SET risk_approver_id = p_by, risk_evaluation_id = p_evaluation WHERE id = p_version AND tenant_id = current_tenant() AND status = 'candidate'
      AND EXISTS (SELECT 1 FROM agent_evaluation e WHERE e.id = p_evaluation AND e.version_id = p_version);
    IF NOT FOUND THEN RAISE 'This version is not waiting for risk approval'; END IF;
  END $$;
CREATE FUNCTION activate_agent(p_version uuid, p_by uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN
    PERFORM lock_organization(true); -- No agent work saved after this uses the version before.
    UPDATE agent_version SET status = 'replaced' WHERE status = 'active' AND tenant_id = current_tenant() AND agent_id = (SELECT v.agent_id FROM agent_version v WHERE v.id = p_version);
    UPDATE agent_version SET status = 'active', approver_id = p_by, activated_at = now() WHERE id = p_version AND tenant_id = current_tenant() AND status = 'candidate';
    IF NOT FOUND THEN RAISE 'This version is not waiting for approval'; END IF;
  END $$;
CREATE FUNCTION suspend_agent(p_agent uuid, p_reason text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN
    PERFORM lock_organization(true);
    UPDATE agent_version SET status = 'suspended', suspended_reason = p_reason WHERE agent_id = p_agent AND tenant_id = current_tenant() AND status = 'active';
    RETURN FOUND;
  END $$;
-- Only from an owner who has left, so nobody can take a colleague's agent.
CREATE FUNCTION take_agent(p_agent uuid, p_by uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN
    UPDATE agent a SET owner_id = p_by WHERE a.id = p_agent AND a.tenant_id = current_tenant()
      AND NOT EXISTS (SELECT 1 FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.user_id = a.owner_id AND m.status = 'active' AND u.status = 'active');
    RETURN FOUND;
  END $$;
REVOKE ALL ON FUNCTION register_agent_version(uuid, text, uuid, jsonb, text, uuid), approve_agent_risk(uuid, uuid, uuid), activate_agent(uuid, uuid), suspend_agent(uuid, text), take_agent(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION register_agent_version(uuid, text, uuid, jsonb, text, uuid), approve_agent_risk(uuid, uuid, uuid), activate_agent(uuid, uuid), suspend_agent(uuid, text), take_agent(uuid, uuid) TO platform_api;

-- "Not yet": nothing happens until another person has decided something.
ALTER TABLE policy_decision DROP CONSTRAINT policy_decision_outcome_check, ADD CONSTRAINT policy_decision_outcome_check CHECK (outcome IN ('allow','deny','review'));

DO $$ DECLARE p policy_version; BEGIN
  FOR p IN SELECT * FROM policy_version WHERE active AND jsonb_typeof(rules->'allow') = 'object' AND NOT rules->'allow' ? 'agent.register' LOOP
    UPDATE policy_version SET active = false WHERE id = p.id;
    INSERT INTO policy_version (tenant_id, version, rules, active, note, based_on)
      SELECT p.tenant_id, max(version) + 1, jsonb_set(p.rules, '{allow}', p.rules->'allow' || '{"agent.register":["sponsor","operator"],"agent.approve_risk":["reviewer"],"agent.activate":["reviewer"]}'), true, 'Platform update: the agent register', p.version
      FROM policy_version WHERE tenant_id = p.tenant_id;
  END LOOP; END $$;
