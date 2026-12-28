-- Agents: the order of approvals and activations is a number that only goes up.

-- A grant covers a model that was approved before the agent was activated. Which came first is a number that only goes up, because a computer's clock can step back.
CREATE SEQUENCE release_order;
ALTER TABLE ai_model ADD COLUMN approved_order bigint;
ALTER TABLE agent_version ADD COLUMN activated_order bigint;
-- For what happened before this, the clock is all there is. At the same moment, the model counts as first, as it did until now.
WITH done AS (SELECT id, approved_at AS at, 1 AS kind FROM ai_model WHERE approved_at IS NOT NULL UNION ALL SELECT id, activated_at, 2 FROM agent_version WHERE activated_at IS NOT NULL),
  placed AS (SELECT id, kind, row_number() OVER (ORDER BY at, kind, id) AS n FROM done),
  models AS (UPDATE ai_model m SET approved_order = p.n FROM placed p WHERE p.kind = 1 AND p.id = m.id)
UPDATE agent_version v SET activated_order = p.n FROM placed p WHERE p.kind = 2 AND p.id = v.id;
SELECT setval('release_order', (SELECT greatest((SELECT max(approved_order) FROM ai_model), (SELECT max(activated_order) FROM agent_version), 0) + 1));
-- Set here and not by the API. Nobody is granted these columns.
CREATE FUNCTION number_release() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$ BEGIN
  IF TG_TABLE_NAME = 'ai_model' THEN NEW.approved_order := nextval('release_order'); ELSE NEW.activated_order := nextval('release_order'); END IF;
  RETURN NEW; END $$;
REVOKE ALL ON FUNCTION number_release() FROM PUBLIC;
CREATE TRIGGER model_order BEFORE UPDATE OF status ON ai_model FOR EACH ROW WHEN (NEW.status = 'approved' AND OLD.status <> 'approved') EXECUTE FUNCTION number_release();
CREATE TRIGGER activation_order BEFORE UPDATE OF status ON agent_version FOR EACH ROW WHEN (NEW.status = 'active' AND OLD.status <> 'active') EXECUTE FUNCTION number_release();

-- The same as in 025, and: the case is still unsorted and exactly as it was approved, and every model the agent names is still approved.
-- An approval changes one case once: after that the case has a queue. Models are locked until this is saved, so a withdrawal cannot slip in between.
CREATE OR REPLACE FUNCTION record_case_queue(p_run uuid, p_case uuid, p_queue text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DECLARE v_revision text := lock_case(p_case); v_agent agent_version; v_models jsonb;
  BEGIN
    SELECT v.* INTO v_agent FROM triage_run t JOIN agent_version v ON v.tenant_id = t.tenant_id AND v.id = t.agent_version_id WHERE t.run_id = p_run AND t.tenant_id = current_tenant();
    IF FOUND THEN
      v_models := v_agent.spec->'models';
      PERFORM 1 FROM ai_model m WHERE m.tenant_id = current_tenant() AND v_models ? (m.provider || '.' || m.name || '.' || m.version) ORDER BY m.id FOR SHARE;
      IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(v_models) AS g(name) WHERE NOT EXISTS (
        SELECT 1 FROM ai_model m WHERE m.tenant_id = current_tenant() AND m.provider || '.' || m.name || '.' || m.version = g.name AND m.status = 'approved' AND m.approved_order < v_agent.activated_order)) THEN RETURN false; END IF;
    END IF;
    UPDATE service_case s SET category = p_queue WHERE s.id = p_case AND s.tenant_id = current_tenant() AND s.classification = 'internal' AND s.category = 'unsorted' AND p_queue IN ('access','device','network','software')
      AND EXISTS (SELECT 1 FROM approval a WHERE a.run_id = p_run AND a.tenant_id = s.tenant_id AND a.record_id = s.id AND a.action = 'case.record_queue' AND a.change_name = 'record_queue'
        AND a.status = 'approved' AND a.expires_at > clock_timestamp() AND a.payload->>'queue' = p_queue AND a.revision = v_revision);
    RETURN FOUND;
  END $$;
