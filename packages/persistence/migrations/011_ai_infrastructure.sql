-- AI Infrastructure module: model catalog, budget and the record of every model request (modules/ai-infrastructure/README.md).
-- Money is in whole millionths of a dollar ("micros"). Nothing here is a real charge while every provider is simulated.

-- What a proposal says never changes. A different price or limit is a new proposal.
CREATE TABLE ai_model (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES organization, provider text NOT NULL, name text NOT NULL, version text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('simulated','live')), location text NOT NULL CHECK (location IN ('local','private','hosted')),
  -- Restricted text never goes to a model, so no model can be cleared for it.
  max_classification text NOT NULL CHECK (max_classification IN ('public','internal')),
  max_input_tokens int NOT NULL CHECK (max_input_tokens BETWEEN 1 AND 1000000), max_output_tokens int NOT NULL CHECK (max_output_tokens BETWEEN 1 AND 100000), timeout_ms int NOT NULL CHECK (timeout_ms BETWEEN 100 AND 30000),
  input_price bigint NOT NULL CHECK (input_price BETWEEN 0 AND 1000000000), output_price bigint NOT NULL CHECK (output_price BETWEEN 0 AND 1000000000), -- micros for a million tokens
  fallback_id uuid, status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','approved','withdrawn')),
  proposed_by uuid NOT NULL, approved_by uuid, withdrawn_by uuid, created_at timestamptz NOT NULL DEFAULT now(), approved_at timestamptz, withdrawn_at timestamptz,
  UNIQUE (tenant_id, id), CHECK (approved_by <> proposed_by), CHECK (fallback_id <> id), CHECK ((approved_by IS NULL) = (approved_at IS NULL)),
  CHECK (status <> 'approved' OR approved_by IS NOT NULL), CHECK (status <> 'proposed' OR approved_by IS NULL), CHECK ((status = 'withdrawn') = (withdrawn_by IS NOT NULL)), CHECK ((withdrawn_by IS NULL) = (withdrawn_at IS NULL)),
  FOREIGN KEY (tenant_id, fallback_id) REFERENCES ai_model (tenant_id, id),
  FOREIGN KEY (tenant_id, proposed_by) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, approved_by) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, withdrawn_by) REFERENCES membership (tenant_id, user_id));
CREATE UNIQUE INDEX one_approved_model ON ai_model (tenant_id, provider, name, version) WHERE status = 'approved';

-- One row for each organization that has set a budget. Without one, every model request is refused.
CREATE TABLE model_budget (
  tenant_id uuid PRIMARY KEY REFERENCES organization, version int NOT NULL DEFAULT 1, monthly_micros bigint NOT NULL CHECK (monthly_micros BETWEEN 0 AND 1000000000000),
  requests_per_minute int NOT NULL CHECK (requests_per_minute BETWEEN 1 AND 1000), set_by uuid NOT NULL, set_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, set_by) REFERENCES membership (tenant_id, user_id));

-- One row for each attempt to use a model, including those the gateway refused. It never holds the text or the answer.
CREATE TABLE model_call (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, run_id uuid NOT NULL, request text NOT NULL CHECK (request ~ '^[a-z][a-z0-9_]{0,49}$'), attempt int NOT NULL CHECK (attempt BETWEEN 1 AND 99),
  step text NOT NULL GENERATED ALWAYS AS (request || '_' || attempt::text) STORED,
  model_id uuid, asked_model_id uuid, classification text CHECK (classification IN ('public','internal','restricted')),
  -- refused: by this gateway, never sent. reserved: sent or about to be. declined: the provider said no. failed: the provider certainly did not do it. unknown: nobody knows.
  status text NOT NULL CHECK (status IN ('refused','reserved','answered','declined','failed','unknown')), reason text,
  estimated_micros bigint NOT NULL DEFAULT 0 CHECK (estimated_micros >= 0), actual_micros bigint CHECK (actual_micros >= 0),
  input_tokens bigint CHECK (input_tokens >= 0), output_tokens bigint CHECK (output_tokens >= 0), usage_source text CHECK (usage_source IN ('simulated','reported')),
  -- What this row takes from the budget: the whole reservation until the actual use is known.
  counted_micros bigint NOT NULL GENERATED ALWAYS AS (CASE WHEN status IN ('reserved','unknown') THEN estimated_micros ELSE coalesce(actual_micros, 0) END) STORED,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), finished_at timestamptz,
  UNIQUE (tenant_id, id), UNIQUE (run_id, request, attempt),
  CHECK ((status = 'reserved') = (finished_at IS NULL)), CHECK (status IN ('reserved','answered') OR reason IS NOT NULL),
  CHECK (status = 'refused' OR (model_id IS NOT NULL AND estimated_micros > 0 AND classification IN ('public','internal'))),
  CHECK (status NOT IN ('answered','declined','failed') OR (actual_micros IS NOT NULL AND input_tokens IS NOT NULL AND output_tokens IS NOT NULL AND usage_source IS NOT NULL)),
  FOREIGN KEY (tenant_id, run_id) REFERENCES run (tenant_id, id),
  FOREIGN KEY (tenant_id, model_id) REFERENCES ai_model (tenant_id, id),
  FOREIGN KEY (tenant_id, asked_model_id) REFERENCES ai_model (tenant_id, id));
CREATE INDEX ON model_call (tenant_id, created_at DESC, id DESC);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['ai_model','model_budget','model_call'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant())', t);
  END LOOP; END $$;

-- Writes one attempt and says whether it may be sent: 'permitted', or why not. The caller has already checked the model's rules
-- and passes any refusal as p_refusal, so refusals are on the same record. Reservations of one organization wait for each other
-- here, so two workers cannot both take the last of the budget.
CREATE FUNCTION reserve_model_call(p_run uuid, p_request text, p_attempt int, p_model uuid, p_asked uuid, p_classification text, p_input_tokens int, p_output_tokens int, p_refusal text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DECLARE v_tenant uuid := current_tenant(); v_budget model_budget; v_model ai_model; v_estimate bigint := 0; v_reason text := p_refusal; v_bad int; v_last timestamptz;
  BEGIN
    IF v_tenant IS NULL THEN RAISE 'No organization is set'; END IF;
    SELECT * INTO v_budget FROM model_budget WHERE tenant_id = v_tenant FOR UPDATE;
    -- Shared until this is saved, so a withdrawal cannot slip in between.
    SELECT * INTO v_model FROM ai_model WHERE tenant_id = v_tenant AND id = p_model FOR SHARE;
    IF v_reason IS NULL AND v_model.status IS DISTINCT FROM 'approved' THEN v_reason := 'model_not_approved'; END IF;
    IF v_reason IS NULL AND NOT (coalesce(p_input_tokens, 0) > 0 AND coalesce(p_output_tokens, 0) > 0) THEN v_reason := 'invalid_arguments'; END IF;
    IF v_reason IS NULL THEN
      -- At least 1, so a free model still needs a budget.
      v_estimate := greatest(1, ceil((p_input_tokens::numeric * v_model.input_price + p_output_tokens::numeric * v_model.output_price) / 1000000));
      IF v_budget.tenant_id IS NULL THEN v_reason := 'budget_exhausted';
      ELSIF (SELECT count(*) FROM model_call WHERE tenant_id = v_tenant AND status <> 'refused' AND created_at > clock_timestamp() - interval '1 minute') >= v_budget.requests_per_minute THEN v_reason := 'rate_limited';
      ELSIF v_estimate > v_budget.monthly_micros - (SELECT coalesce(sum(counted_micros), 0) FROM model_call WHERE tenant_id = v_tenant AND created_at >= date_trunc('month', clock_timestamp(), 'UTC')) THEN v_reason := 'budget_exhausted';
      ELSE
        -- Five failures in a row pause the provider for 30 seconds. Then one attempt at a time is let through until one is answered.
        SELECT count(*) FILTER (WHERE status IN ('failed','unknown')), max(finished_at) INTO v_bad, v_last FROM (
          SELECT c.status, c.finished_at FROM model_call c JOIN ai_model m ON m.id = c.model_id
          WHERE c.tenant_id = v_tenant AND m.provider = v_model.provider AND c.status IN ('answered','declined','failed','unknown') AND c.reason IS DISTINCT FROM 'not_sent' ORDER BY c.finished_at DESC LIMIT 5) recent;
        IF v_bad = 5 AND (v_last > clock_timestamp() - interval '30 seconds' OR EXISTS (
          SELECT 1 FROM model_call c JOIN ai_model m ON m.id = c.model_id WHERE c.tenant_id = v_tenant AND m.provider = v_model.provider AND c.status = 'reserved' AND c.created_at > clock_timestamp() - interval '2 minutes')) THEN v_reason := 'provider_paused'; END IF;
      END IF;
    END IF;
    INSERT INTO model_call (tenant_id, run_id, request, attempt, model_id, asked_model_id, classification, status, reason, estimated_micros, finished_at)
      VALUES (v_tenant, p_run, p_request, p_attempt, v_model.id, (SELECT id FROM ai_model WHERE tenant_id = v_tenant AND id = p_asked), CASE WHEN p_classification IN ('public','internal','restricted') THEN p_classification END,
        CASE WHEN v_reason IS NULL THEN 'reserved' ELSE 'refused' END, v_reason, CASE WHEN v_reason IS NULL THEN v_estimate ELSE 0 END, CASE WHEN v_reason IS NOT NULL THEN clock_timestamp() END);
    RETURN coalesce(v_reason, 'permitted');
  END $$;
REVOKE ALL ON FUNCTION reserve_model_call(uuid, text, int, uuid, uuid, text, int, int, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION reserve_model_call(uuid, text, int, uuid, uuid, text, int, int, text) TO platform_worker;

-- Settles the reservation in the same transaction that saves how the call ended, whatever happens to the run afterwards.
CREATE FUNCTION settle_model_call() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DECLARE v_status text; v_reason text; v_in bigint := 0; v_out bigint := 0;
  BEGIN
    IF NEW.status = 'succeeded' AND NEW.result->>'outcome' IN ('answered','declined','failed') THEN
      v_status := NEW.result->>'outcome'; v_reason := NEW.result->>'reason';
      v_in := coalesce((NEW.result->'usage'->>'inputTokens')::bigint, 0); v_out := coalesce((NEW.result->'usage'->>'outputTokens')::bigint, 0);
    ELSIF NEW.status IN ('refused','not_made') THEN v_status := 'failed'; v_reason := 'not_sent';
    -- An unusable answer included: it was made, and nobody knows what it used.
    ELSE v_status := 'unknown'; v_reason := coalesce(NEW.result->>'reason', 'outcome_unknown'); END IF;
    UPDATE model_call c SET status = v_status, reason = v_reason, finished_at = clock_timestamp(),
      input_tokens = CASE WHEN v_status <> 'unknown' THEN v_in END, output_tokens = CASE WHEN v_status <> 'unknown' THEN v_out END,
      actual_micros = CASE WHEN v_status <> 'unknown' THEN ceil((v_in::numeric * m.input_price + v_out::numeric * m.output_price) / 1000000) END,
      usage_source = CASE WHEN v_status <> 'unknown' THEN CASE m.mode WHEN 'live' THEN 'reported' ELSE 'simulated' END END
      FROM ai_model m WHERE m.id = c.model_id AND c.tenant_id = NEW.tenant_id AND c.run_id = NEW.run_id AND c.step = NEW.step AND c.status = 'reserved';
    RETURN NULL;
  END $$;
CREATE TRIGGER model_call_settled AFTER UPDATE OF status ON outside_call FOR EACH ROW WHEN (NEW.status <> OLD.status AND NEW.status <> 'started' AND NEW.name = 'model') EXECUTE FUNCTION settle_model_call();

GRANT SELECT ON ai_model, model_budget, model_call TO platform_api, platform_worker;
GRANT INSERT ON ai_model, model_budget TO platform_api;
GRANT UPDATE (status, approved_by, approved_at, withdrawn_by, withdrawn_at) ON ai_model TO platform_api;
GRANT UPDATE (version, monthly_micros, requests_per_minute, set_by, set_at) ON model_budget TO platform_api;

-- Existing organizations get a new policy version with this module's actions, as migration 007 did. Older versions stay as they were.
DO $$ DECLARE p policy_version; BEGIN
  FOR p IN SELECT * FROM policy_version WHERE active AND jsonb_typeof(rules->'allow') = 'object' AND NOT rules->'allow' ? 'model.read' LOOP
    UPDATE policy_version SET active = false WHERE id = p.id;
    INSERT INTO policy_version (tenant_id, version, rules, active, note, based_on)
      SELECT p.tenant_id, max(version) + 1, jsonb_set(p.rules, '{allow}', p.rules->'allow' || '{"model.read":["admin","sponsor","reviewer","operator","auditor"],"model.propose":["operator"],"model.approve":["reviewer"],"model.withdraw":["admin","reviewer"],"model.test":["operator"],"budget.set":["sponsor"]}'), true, 'Platform update: the AI Infrastructure module', p.version
      FROM policy_version WHERE tenant_id = p.tenant_id;
  END LOOP; END $$;
