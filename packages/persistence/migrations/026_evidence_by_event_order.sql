-- Executive: evidence is counted by order of events, and a decision belongs to an approved case.

-- Evidence counts for a case version by order and not by time, because a computer's clock can step back.
-- `evidence_from` is a place in the order of events: what started after it was started under this version. It is given out once, when the version is approved.
ALTER TABLE investment_case ADD COLUMN evidence_from bigint;
UPDATE investment_case k SET evidence_from = coalesce((SELECT max(e.seq) FROM event e WHERE e.tenant_id = k.tenant_id AND e.initiative_id = k.initiative_id AND e.envelope->>'type' = 'investment.approved' AND e.envelope->'data'->>'caseId' = k.id::text), nextval(pg_get_serial_sequence('event', 'seq')))
  WHERE k.decided_by IS NOT NULL AND k.status IN ('approved','replaced');
ALTER TABLE investment_case ADD CHECK (status <> 'approved' OR evidence_from IS NOT NULL);

-- What the API's own login can no longer do, whatever its code says: write a record that is already decided, change one that is, or name someone who may not do this.
-- The database cannot know who sits at the keyboard, so another person with the same role could still be named.
CREATE FUNCTION may_do(p_tenant uuid, p_user uuid, p_action text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM membership m JOIN app_user u ON u.id = m.user_id JOIN policy_version p ON p.tenant_id = m.tenant_id AND p.active
      WHERE m.tenant_id = p_tenant AND m.user_id = p_user AND m.status = 'active' AND u.status = 'active' AND p.rules->'allow'->p_action ? m.role
        -- Admins and operators may never approve, whatever a policy says (packages/security/policy.ts).
        AND (p_action = 'investment.propose' OR m.role NOT IN ('admin','operator')))
    AND NOT EXISTS (SELECT 1 FROM platform_state s WHERE s.tenant_id = p_tenant AND s.stopped) $$;

-- For investment_case and removed_cost, which move alike: proposed, then decided once by someone else.
CREATE FUNCTION guard_investment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DECLARE v_yes text := CASE TG_TABLE_NAME WHEN 'investment_case' THEN 'approved' ELSE 'confirmed' END;
  BEGIN
    IF TG_OP = 'INSERT' THEN
      IF NEW.status <> 'proposed' OR NEW.decided_by IS NOT NULL THEN RAISE 'A new record starts as proposed'; END IF;
      IF NOT may_do(NEW.tenant_id, NEW.author_id, 'investment.propose') THEN RAISE 'This person may not propose'; END IF;
      NEW.created_at := clock_timestamp();
      IF TG_TABLE_NAME = 'investment_case' THEN NEW.evidence_from := NULL; END IF;
      RETURN NEW;
    END IF;
    IF OLD.status = 'proposed' AND NEW.status IN (v_yes, 'rejected') THEN
      IF NEW.decided_by IS NULL OR NEW.decided_by = NEW.author_id OR NOT may_do(NEW.tenant_id, NEW.decided_by, 'investment.approve') THEN RAISE 'This person may not decide on it'; END IF;
      NEW.decided_at := clock_timestamp();
      IF TG_TABLE_NAME = 'investment_case' THEN NEW.evidence_from := CASE WHEN NEW.status = 'approved' THEN nextval(pg_get_serial_sequence('event', 'seq')) END; END IF;
      RETURN NEW;
    END IF;
    -- A newer version takes the place of one that waits or is in force. What was decided about it stays as it was.
    IF TG_TABLE_NAME = 'investment_case' AND OLD.status IN ('proposed','approved') AND NEW.status = 'replaced' AND (to_jsonb(NEW) - 'status') = (to_jsonb(OLD) - 'status') THEN RETURN NEW; END IF;
    RAISE 'This has already been decided';
  END $$;
CREATE TRIGGER guarded BEFORE INSERT OR UPDATE ON investment_case FOR EACH ROW EXECUTE FUNCTION guard_investment();
CREATE TRIGGER guarded BEFORE INSERT OR UPDATE ON removed_cost FOR EACH ROW EXECUTE FUNCTION guard_investment();

-- A decision belongs to an approved case, and the kept review has to be about that case and support the answer.
-- The database does not work the evidence out again, so it cannot tell whether every number in the text is right.
CREATE FUNCTION guard_investment_decision() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DECLARE v_review jsonb := NEW.review::jsonb; v_content jsonb;
  BEGIN
    SELECT k.content INTO v_content FROM investment_case k WHERE k.id = NEW.case_id AND k.tenant_id = NEW.tenant_id AND k.status = 'approved' AND v_review#>>'{case,id}' = k.id::text AND v_review#>>'{case,version}' = k.version::text FOR SHARE;
    IF v_content IS NULL OR v_review#>'{case,content,thresholds}' IS DISTINCT FROM v_content->'thresholds' OR v_review#>'{case,content,chosen}' IS DISTINCT FROM v_content->'chosen' THEN RAISE 'This is not a review of an approved case'; END IF;
    IF NOT may_do(NEW.tenant_id, NEW.decided_by, 'investment.decide') THEN RAISE 'This person may not decide'; END IF;
    IF v_review#>>ARRAY['answers', NEW.decision, 'support'] IS DISTINCT FROM 'supported' THEN RAISE 'The review does not support this answer'; END IF;
    IF NEW.decision = 'scale' AND (coalesce(jsonb_array_length(v_review->'checks'), 0) = 0 OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_review->'checks') x WHERE x->>'status' IS DISTINCT FROM 'met')) THEN RAISE 'Not every result was reached'; END IF;
    NEW.decided_at := clock_timestamp();
    RETURN NEW;
  END $$;
CREATE TRIGGER guarded BEFORE INSERT ON investment_decision FOR EACH ROW EXECUTE FUNCTION guard_investment_decision();
REVOKE ALL ON FUNCTION may_do(uuid, uuid, text), guard_investment(), guard_investment_decision() FROM PUBLIC;
