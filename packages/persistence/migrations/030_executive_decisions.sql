-- Executive decisions: the shape of a kept review, and the order of decisions.

-- Which numbered shape the kept review has, so that only a page that knows it draws it. Null for reviews kept before shapes were numbered. Those are shown as they were saved.
ALTER TABLE investment_decision ADD COLUMN shape int CHECK (shape > 0);
-- The order of decisions, because a clock can step back.
ALTER TABLE investment_decision ADD COLUMN seq bigint GENERATED ALWAYS AS IDENTITY;

-- The sponsor can still stop after deciding to scale or redesign. That is a second decision, and the first stays on record.
ALTER TABLE investment_decision DROP CONSTRAINT investment_decision_case_id_key;
CREATE UNIQUE INDEX one_way_forward ON investment_decision (tenant_id, case_id) WHERE decision <> 'stop';
CREATE UNIQUE INDEX one_stop ON investment_decision (tenant_id, case_id) WHERE decision = 'stop';

-- As in migration 026, and after a decision only a stop may follow. The case is locked, so two decisions cannot pass each other.
CREATE OR REPLACE FUNCTION guard_investment_decision() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DECLARE v_review jsonb := NEW.review::jsonb; v_content jsonb;
  BEGIN
    SELECT k.content INTO v_content FROM investment_case k WHERE k.id = NEW.case_id AND k.tenant_id = NEW.tenant_id AND k.status = 'approved' AND v_review#>>'{case,id}' = k.id::text AND v_review#>>'{case,version}' = k.version::text FOR UPDATE;
    IF v_content IS NULL OR v_review#>'{case,content,thresholds}' IS DISTINCT FROM v_content->'thresholds' OR v_review#>'{case,content,chosen}' IS DISTINCT FROM v_content->'chosen' THEN RAISE 'This is not a review of an approved case'; END IF;
    IF NOT may_do(NEW.tenant_id, NEW.decided_by, 'investment.decide') THEN RAISE 'This person may not decide'; END IF;
    IF NEW.decision <> 'stop' AND EXISTS (SELECT 1 FROM investment_decision x WHERE x.case_id = NEW.case_id AND x.tenant_id = NEW.tenant_id) THEN RAISE 'After a decision, only a stop may follow'; END IF;
    IF v_review#>>ARRAY['answers', NEW.decision, 'support'] IS DISTINCT FROM 'supported' THEN RAISE 'The review does not support this answer'; END IF;
    IF NEW.decision = 'scale' AND (coalesce(jsonb_array_length(v_review->'checks'), 0) = 0 OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_review->'checks') x WHERE x->>'status' IS DISTINCT FROM 'met')) THEN RAISE 'Not every result was reached'; END IF;
    NEW.decided_at := clock_timestamp();
    RETURN NEW;
  END $$;

-- A version gives way only to a newer one. Checked when the transaction ends, because the old one is set aside just before the new one takes its place.
CREATE FUNCTION guard_investment_replaced() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM investment_case k WHERE k.tenant_id = NEW.tenant_id AND k.initiative_id = NEW.initiative_id AND k.version > NEW.version AND (OLD.status = 'proposed' OR k.evidence_from IS NOT NULL)) THEN RAISE 'Nothing newer takes the place of this version'; END IF;
    RETURN NULL;
  END $$;
CREATE CONSTRAINT TRIGGER replaced AFTER UPDATE ON investment_case DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'replaced') EXECUTE FUNCTION guard_investment_replaced();
REVOKE ALL ON FUNCTION guard_investment_replaced() FROM PUBLIC;
