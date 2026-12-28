-- Model gateway: reservations that were never sent are closed.

-- Migration 017 left a reservation open if another call had the same run and step under a different name. That one was never sent either.
UPDATE model_call c SET status = 'failed', reason = 'not_sent', finished_at = clock_timestamp(), input_tokens = 0, output_tokens = 0, actual_micros = 0, usage_source = CASE m.mode WHEN 'live' THEN 'reported' ELSE 'simulated' END
  FROM ai_model m WHERE m.id = c.model_id AND c.status = 'reserved' AND NOT EXISTS (SELECT 1 FROM outside_call o WHERE o.run_id = c.run_id AND o.step = c.step AND o.name = 'model');

-- Which text a reservation is for, so another text of the same size cannot be sent with it. A fingerprint can confirm a guess at the text, so it is
-- kept only while the call is open, and never for a refused request.
ALTER TABLE model_call ADD COLUMN text_hash text CHECK (text_hash ~ '^[0-9a-f]{64}$'), ADD CHECK (text_hash IS NULL OR status = 'reserved');
UPDATE model_call c SET text_hash = encode(sha256(convert_to(o.request->>'text', 'UTF8')), 'hex') FROM outside_call o WHERE c.status = 'reserved' AND o.run_id = c.run_id AND o.step = c.step AND o.name = 'model';

-- The same as in 017, and clears the fingerprint.
CREATE OR REPLACE FUNCTION settle_model_call() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DECLARE v_status text; v_reason text; v_in bigint := 0; v_out bigint := 0;
  BEGIN
    IF NEW.tenant_id IS DISTINCT FROM current_tenant() OR TG_RELID <> 'outside_call'::regclass THEN RAISE 'A reservation is settled only by its own organization''s saved call'; END IF;
    IF NEW.status = 'succeeded' AND NEW.result->>'outcome' IN ('answered','declined','failed') THEN
      v_status := NEW.result->>'outcome'; v_reason := NEW.result->>'reason';
      v_in := coalesce((NEW.result->'usage'->>'inputTokens')::bigint, 0); v_out := coalesce((NEW.result->'usage'->>'outputTokens')::bigint, 0);
    ELSIF NEW.status IN ('refused','not_made') THEN v_status := 'failed'; v_reason := 'not_sent';
    -- An unusable answer included: it was made, and nobody knows what it used.
    ELSE v_status := 'unknown'; v_reason := coalesce(NEW.result->>'reason', 'outcome_unknown'); END IF;
    UPDATE model_call c SET status = v_status, reason = v_reason, text_hash = NULL, finished_at = clock_timestamp(),
      input_tokens = CASE WHEN v_status <> 'unknown' THEN v_in END, output_tokens = CASE WHEN v_status <> 'unknown' THEN v_out END,
      actual_micros = CASE WHEN v_status <> 'unknown' THEN ceil((v_in::numeric * m.input_price + v_out::numeric * m.output_price) / 1000000) END,
      usage_source = CASE WHEN v_status <> 'unknown' THEN CASE m.mode WHEN 'live' THEN 'reported' ELSE 'simulated' END END
      FROM ai_model m WHERE m.id = c.model_id AND c.tenant_id = NEW.tenant_id AND c.run_id = NEW.run_id AND c.step = NEW.step AND c.status = 'reserved';
    RETURN NULL;
  END $$;

-- The same as in 017, with the fingerprint of the text.
DROP FUNCTION reserve_model_call(uuid, text, int, uuid, uuid, text, int, int, text);
CREATE FUNCTION reserve_model_call(p_run uuid, p_request text, p_attempt int, p_model uuid, p_asked uuid, p_classification text, p_input_tokens int, p_output_tokens int, p_refusal text, p_text_hash text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DECLARE v_tenant uuid := current_tenant(); v_budget model_budget; v_model ai_model; v_estimate bigint := 0; v_reason text := p_refusal; v_bad int; v_last timestamptz;
  BEGIN
    IF v_tenant IS NULL THEN RAISE 'No organization is set'; END IF;
    SELECT * INTO v_budget FROM model_budget WHERE tenant_id = v_tenant FOR UPDATE;
    -- Shared until this is saved, so a withdrawal cannot slip in between.
    SELECT * INTO v_model FROM ai_model WHERE tenant_id = v_tenant AND id = p_model FOR SHARE;
    IF v_reason IS NULL AND v_model.status IS DISTINCT FROM 'approved' THEN v_reason := 'model_not_approved'; END IF;
    IF v_reason IS NULL AND NOT (coalesce(p_input_tokens, 0) > 0 AND coalesce(p_output_tokens, 0) > 0 AND coalesce(p_text_hash, '') ~ '^[0-9a-f]{64}$') THEN v_reason := 'invalid_arguments'; END IF;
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
          WHERE c.tenant_id = v_tenant AND m.provider = v_model.provider AND c.status IN ('answered','declined','failed','unknown') AND c.reason IS DISTINCT FROM 'not_sent' AND c.reason IS DISTINCT FROM 'interrupted' ORDER BY c.finished_at DESC LIMIT 5) recent;
        IF v_bad = 5 AND (v_last > clock_timestamp() - interval '30 seconds' OR EXISTS (
          SELECT 1 FROM model_call c JOIN ai_model m ON m.id = c.model_id WHERE c.tenant_id = v_tenant AND m.provider = v_model.provider AND c.status = 'reserved' AND c.created_at > clock_timestamp() - interval '2 minutes')) THEN v_reason := 'provider_paused'; END IF;
      END IF;
    END IF;
    INSERT INTO model_call (tenant_id, run_id, request, attempt, model_id, asked_model_id, classification, status, reason, estimated_micros, text_hash, finished_at)
      VALUES (v_tenant, p_run, p_request, p_attempt, v_model.id, (SELECT id FROM ai_model WHERE tenant_id = v_tenant AND id = p_asked), CASE WHEN p_classification IN ('public','internal','restricted') THEN p_classification END,
        CASE WHEN v_reason IS NULL THEN 'reserved' ELSE 'refused' END, v_reason, CASE WHEN v_reason IS NULL THEN v_estimate ELSE 0 END, CASE WHEN v_reason IS NULL THEN p_text_hash END, CASE WHEN v_reason IS NOT NULL THEN clock_timestamp() END);
    RETURN coalesce(v_reason, 'permitted');
  END $$;
REVOKE ALL ON FUNCTION reserve_model_call(uuid, text, int, uuid, uuid, text, int, int, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION reserve_model_call(uuid, text, int, uuid, uuid, text, int, int, text, text) TO platform_worker;

-- The same as in 017, and compares the text itself. The longest answer must be a whole number, 1 or more.
CREATE OR REPLACE FUNCTION require_model_reservation() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
  DECLARE v_in numeric := octet_length(NEW.request->>'text') + 16; v_out numeric := (NEW.request->>'maxOutputTokens')::numeric;
  BEGIN
    PERFORM 1 FROM model_call c JOIN ai_model m ON m.id = c.model_id
      WHERE c.tenant_id = NEW.tenant_id AND c.run_id = NEW.run_id AND c.step = NEW.step AND c.status = 'reserved'
        AND (NEW.request->>'provider', NEW.request->>'model', NEW.request->>'version') = (m.provider, m.name, m.version)
        AND c.text_hash = encode(sha256(convert_to(NEW.request->>'text', 'UTF8')), 'hex')
        AND v_in <= m.max_input_tokens AND v_out BETWEEN 1 AND m.max_output_tokens AND v_out = trunc(v_out) AND ceil((v_in * m.input_price + v_out * m.output_price) / 1000000) <= c.estimated_micros;
    IF NOT FOUND THEN RAISE 'A model call needs its own reservation'; END IF;
    RETURN NEW;
  END $$;
