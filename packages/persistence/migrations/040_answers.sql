-- Agents module: one question answered from the knowledge library by a registered agent (modules/agents/answer.ts).
-- The run, its model requests and its policy decisions stay where they are. answer_run holds what the task adds: the question, the model's reply and which passages were shown.
-- This is the only table that keeps the text of an answer. A row is written once, when the run has its result, and never changed.
CREATE TABLE answer_run (
  run_id uuid PRIMARY KEY, tenant_id uuid NOT NULL, agent_version_id uuid NOT NULL, question text NOT NULL CHECK (length(question) BETWEEN 5 AND 300),
  outcome text NOT NULL CHECK (outcome IN ('answered','person')), reason text CHECK (length(reason) BETWEEN 1 AND 100), answer text CHECK (length(answer) BETWEEN 1 AND 2000),
  -- Only their IDs, in the order shown: whoever looks later is checked against the access list of that moment.
  passage_ids uuid[] NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((outcome = 'answered') = (answer IS NOT NULL)), CHECK ((outcome = 'person') = (reason IS NOT NULL)),
  FOREIGN KEY (tenant_id, run_id) REFERENCES run (tenant_id, id),
  FOREIGN KEY (tenant_id, agent_version_id) REFERENCES agent_version (tenant_id, id));
-- The passages a run found, saved before the model is asked, so that a run that starts again after a failure shows and records the same ones.
-- No foreign key into the Knowledge module: every use of an ID goes through its own check.
CREATE TABLE answer_passage (
  tenant_id uuid NOT NULL, run_id uuid NOT NULL, position int NOT NULL CHECK (position BETWEEN 1 AND 9), passage_id uuid NOT NULL, found_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (run_id, position), FOREIGN KEY (tenant_id, run_id) REFERENCES run (tenant_id, id));
ALTER TABLE answer_run ENABLE ROW LEVEL SECURITY; ALTER TABLE answer_run FORCE ROW LEVEL SECURITY;
ALTER TABLE answer_passage ENABLE ROW LEVEL SECURITY; ALTER TABLE answer_passage FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON answer_run USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
CREATE POLICY tenant_scope ON answer_passage USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT ON answer_run, answer_passage TO platform_api, platform_worker;
-- The worker adds rows and can change none: there is no UPDATE and no DELETE for anyone.
GRANT INSERT ON answer_run, answer_passage TO platform_worker;
