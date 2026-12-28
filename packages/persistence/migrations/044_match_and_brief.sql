-- Agents module: two more agents get a runner. The record matcher recommends what a person should decide about one pair of party rows (modules/agents/match.ts),
-- and the weekly brief puts figures that already exist into a few lines for the sponsor (modules/agents/brief.ts). Neither changes a business record, so neither asks for an approval.

-- One recommendation for each run. The evidence is worked out in code from the two rows and holds numbers and yes or no only. The explanation is the model's reply as it came.
-- A restricted record gets 'unsure' with the reason and nothing else: no evidence is kept and no model is asked.
-- No foreign key into the Data module: the pair is found by its ID each time, under that module's own rules.
CREATE TABLE match_recommendation (
  run_id uuid PRIMARY KEY, tenant_id uuid NOT NULL, agent_version_id uuid NOT NULL, match_id uuid NOT NULL,
  recommendation text NOT NULL CHECK (recommendation IN ('same','different','unsure')), reason text CHECK (length(reason) BETWEEN 1 AND 100),
  evidence jsonb CHECK (jsonb_typeof(evidence) = 'object'), explanation text CHECK (length(explanation) BETWEEN 1 AND 2000), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Either the model's reply, or why there is none.
  CHECK ((explanation IS NULL) <> (reason IS NULL)),
  CHECK ((evidence IS NULL) = (reason IS NOT DISTINCT FROM 'record_restricted')), CHECK (evidence IS NOT NULL OR recommendation = 'unsure'),
  FOREIGN KEY (tenant_id, run_id) REFERENCES run (tenant_id, id),
  FOREIGN KEY (tenant_id, agent_version_id) REFERENCES agent_version (tenant_id, id));
CREATE INDEX ON match_recommendation (tenant_id, match_id);

-- The figures of a brief, saved before the model is asked, so that a run that starts again after a failure writes about the same numbers.
CREATE TABLE brief_figures (
  run_id uuid PRIMARY KEY, tenant_id uuid NOT NULL, agent_version_id uuid NOT NULL, figures jsonb NOT NULL CHECK (jsonb_typeof(figures) = 'object'), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (tenant_id, run_id) REFERENCES run (tenant_id, id),
  FOREIGN KEY (tenant_id, agent_version_id) REFERENCES agent_version (tenant_id, id));
-- What the run ended with: the model's two sentences, or why there are none. Written once.
CREATE TABLE brief_run (
  run_id uuid PRIMARY KEY REFERENCES brief_figures, tenant_id uuid NOT NULL, summary text CHECK (length(summary) BETWEEN 1 AND 2000), reason text CHECK (length(reason) BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), CHECK ((summary IS NULL) <> (reason IS NULL)),
  FOREIGN KEY (tenant_id, run_id) REFERENCES run (tenant_id, id));

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['match_recommendation','brief_figures','brief_run'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant())', t);
  END LOOP; END $$;
GRANT SELECT ON match_recommendation, brief_figures, brief_run TO platform_api, platform_worker;
-- The worker adds rows and can change none: there is no UPDATE and no DELETE for anyone.
GRANT INSERT ON match_recommendation, brief_figures, brief_run TO platform_worker;

-- Until now no task read parties. The record matcher reads the cleaned rows of one pair and of their two records, and the brief counts rows.
-- So the worker may read these columns and nothing more: not a file as it was received, not a row as it arrived, and it still cannot write to any party table.
GRANT SELECT (id, tenant_id, left_silver, right_silver, score, status) ON party_match TO platform_worker;
GRANT SELECT (id, seq, tenant_id, gold_id, source, external_id, name, name_key, email, phone, postcode, classification) ON party_silver TO platform_worker;
GRANT SELECT (id, tenant_id, classification, merged_into) ON party_gold TO platform_worker;
GRANT SELECT (id, tenant_id, outcome) ON party_bronze TO platform_worker;
GRANT SELECT (id, tenant_id, rule) ON party_merge TO platform_worker;
