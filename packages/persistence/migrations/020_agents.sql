-- Agents module: triage of service cases (docs/adr/0008-agent-runs.md, modules/agents/README.md).
-- Runs, model requests, approvals and receipts stay where they are. These tables hold only what triage adds to a run.
-- `revision` is the case as it was read, so an answer about one text is never applied to another. Null for a restricted case, which is never read.
-- `question` and `rules` can repeat words from the case. No route returns them once the case is restricted.
CREATE TABLE triage_run (
  run_id uuid PRIMARY KEY, tenant_id uuid NOT NULL, case_id uuid NOT NULL, method text NOT NULL CHECK (method IN ('agent','rules')), agent_version_id uuid,
  revision text, rules jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Null until there is an answer. A run that is stopped before that has none; the run itself says why.
  outcome text CHECK (outcome IN ('queue','question','person')), queue text CHECK (queue IN ('access','device','network','software')), question text, reason text, decided_at timestamptz,
  CHECK ((method = 'agent') = (agent_version_id IS NOT NULL)), CHECK (outcome IS NOT DISTINCT FROM CASE WHEN queue IS NOT NULL THEN 'queue' WHEN question IS NOT NULL THEN 'question' WHEN reason IS NOT NULL THEN 'person' END),
  CHECK (num_nonnulls(queue, question, reason) <= 1), CHECK ((outcome IS NULL) = (decided_at IS NULL)),
  FOREIGN KEY (tenant_id, run_id) REFERENCES run (tenant_id, id),
  FOREIGN KEY (tenant_id, case_id) REFERENCES service_case (tenant_id, id),
  FOREIGN KEY (tenant_id, agent_version_id) REFERENCES agent_version (tenant_id, id));
CREATE INDEX ON triage_run (tenant_id, case_id);
-- Each tool a run used, once. The names are fixed in modules/agents/triage.ts.
CREATE TABLE triage_step (
  tenant_id uuid NOT NULL, run_id uuid NOT NULL, tool text NOT NULL, used_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (run_id, tool), FOREIGN KEY (tenant_id, run_id) REFERENCES run (tenant_id, id));
-- The passages shown to the model. Only their IDs: whoever looks later is checked against the access list of that moment.
-- No foreign key into the Knowledge module: every use of an ID goes through its own check, which refuses one that is missing or belongs to another organization.
CREATE TABLE triage_passage (
  tenant_id uuid NOT NULL, run_id uuid NOT NULL, position int NOT NULL CHECK (position BETWEEN 1 AND 9), passage_id uuid NOT NULL, cited boolean NOT NULL DEFAULT false,
  PRIMARY KEY (run_id, position), FOREIGN KEY (tenant_id, run_id) REFERENCES run (tenant_id, id));
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['triage_run','triage_step','triage_passage'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant())', t);
  END LOOP; END $$;
GRANT SELECT ON triage_run, triage_step, triage_passage TO platform_api, platform_worker;
GRANT INSERT ON triage_run, triage_step, triage_passage TO platform_worker;
GRANT UPDATE (outcome, queue, question, reason, decided_at) ON triage_run TO platform_worker;
GRANT UPDATE (cited) ON triage_passage TO platform_worker;

-- Holds an internal case still until the transaction ends, and says which revision it is. Null for a restricted, unlabelled or unknown case, so nothing can be proposed for one.
CREATE FUNCTION lock_case(p_case uuid) RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT md5(s::text) FROM service_case s WHERE s.id = p_case AND s.tenant_id = current_tenant() AND s.classification = 'internal' FOR UPDATE $$;
-- The worker may not change a case in any other way. The database looks for the approval itself, so a mistake in the task cannot record a queue nobody approved.
CREATE FUNCTION record_case_queue(p_run uuid, p_case uuid, p_queue text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN
    UPDATE service_case s SET category = p_queue WHERE s.id = p_case AND s.tenant_id = current_tenant() AND s.classification = 'internal' AND p_queue IN ('access','device','network','software')
      AND EXISTS (SELECT 1 FROM approval a WHERE a.run_id = p_run AND a.tenant_id = s.tenant_id AND a.record_id = s.id AND a.action = 'case.record_queue' AND a.status = 'approved' AND a.expires_at > clock_timestamp() AND a.payload->>'queue' = p_queue);
    RETURN FOUND;
  END $$;
-- An approval keeps the case's text for the approver. When the case becomes restricted, by whatever route, that copy goes at once.
-- It does not end the approval here: that would take the job's lock after the case's, against the worker's order. The worker refuses the change instead.
CREATE FUNCTION hide_case_source() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN UPDATE approval SET source = NULL WHERE tenant_id = NEW.tenant_id AND record_id = NEW.id AND source IS NOT NULL; RETURN NULL; END $$;
CREATE TRIGGER case_source_hidden AFTER UPDATE OF classification ON service_case FOR EACH ROW WHEN (NEW.classification = 'restricted' AND OLD.classification IS DISTINCT FROM 'restricted') EXECUTE FUNCTION hide_case_source();
REVOKE ALL ON FUNCTION lock_case(uuid), record_case_queue(uuid, uuid, text), hide_case_source() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lock_case(uuid), record_case_queue(uuid, uuid, text) TO platform_worker;

-- Existing organizations get a new policy version with this module's actions, as migration 007 did. Older versions stay as they were.
DO $$ DECLARE p policy_version; BEGIN
  FOR p IN SELECT * FROM policy_version WHERE active AND jsonb_typeof(rules->'allow') = 'object' AND NOT rules->'allow' ? 'case.triage' LOOP
    UPDATE policy_version SET active = false WHERE id = p.id;
    INSERT INTO policy_version (tenant_id, version, rules, active, note, based_on)
      SELECT p.tenant_id, max(version) + 1, jsonb_set(p.rules, '{allow}', p.rules->'allow' || '{"case.triage":["operator"],"case.record_queue":["operator"],"tool.call":["operator"],"model.call":["operator"]}'), true, 'Platform update: the Agents module', p.version
      FROM policy_version WHERE tenant_id = p.tenant_id;
  END LOOP; END $$;
