-- Approvals: the change is named, a restricted record ends them, and who may never decide (docs/adr/0007-approvals.md).

-- Which of the task's changes was approved. What was asked before this has no name on record, so it can no longer be decided or used.
ALTER TABLE approval ADD COLUMN change_name text, ADD COLUMN change_title text, ADD COLUMN source_hidden boolean NOT NULL DEFAULT false;
UPDATE approval SET status = 'void', void_reason = 'approval_mismatch' WHERE status IN ('waiting','approved');
ALTER TABLE approval ADD CONSTRAINT approval_names_its_change CHECK (status NOT IN ('waiting','approved') OR (change_name IS NOT NULL AND change_title IS NOT NULL));
GRANT INSERT (change_name, change_title) ON approval TO platform_worker;
CREATE INDEX ON approval (tenant_id, record_id);

-- Once a record is restricted, no approval of a change to it shows its text or can be used. The text is removed, so no way of reading the table shows it.
CREATE FUNCTION hide_approvals() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN
    UPDATE approval SET source_hidden = source_hidden OR source IS NOT NULL, source = NULL,
        status = CASE WHEN status IN ('waiting','approved') THEN 'void' ELSE status END, void_reason = CASE WHEN status IN ('waiting','approved') THEN 'record_restricted' ELSE void_reason END
      WHERE tenant_id = NEW.tenant_id AND record_id = NEW.id AND (source IS NOT NULL OR status IN ('waiting','approved'));
    RETURN NULL;
  END $$;
CREATE TRIGGER approvals_hide AFTER UPDATE OF classification ON service_case FOR EACH ROW WHEN (NEW.classification = 'restricted' AND OLD.classification IS DISTINCT FROM NEW.classification) EXECUTE FUNCTION hide_approvals();
CREATE TRIGGER approvals_hide AFTER UPDATE OF classification ON knowledge_document FOR EACH ROW WHEN (NEW.classification = 'restricted' AND OLD.classification IS DISTINCT FROM NEW.classification) EXECUTE FUNCTION hide_approvals();
-- This also ends the approval, so the trigger that only took a case's text away is no longer needed.
DROP TRIGGER case_source_hidden ON service_case;
DROP FUNCTION hide_case_source();
-- The Agents module looks for the approval itself. Now for this change, too.
CREATE OR REPLACE FUNCTION record_case_queue(p_run uuid, p_case uuid, p_queue text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN
    UPDATE service_case s SET category = p_queue WHERE s.id = p_case AND s.tenant_id = current_tenant() AND s.classification = 'internal' AND p_queue IN ('access','device','network','software')
      AND EXISTS (SELECT 1 FROM approval a WHERE a.run_id = p_run AND a.tenant_id = s.tenant_id AND a.record_id = s.id AND a.action = 'case.record_queue' AND a.change_name = 'record_queue' AND a.status = 'approved' AND a.expires_at > clock_timestamp() AND a.payload->>'queue' = p_queue);
    RETURN FOUND;
  END $$;
UPDATE approval a SET source = NULL, source_hidden = true WHERE source IS NOT NULL AND (EXISTS (SELECT 1 FROM service_case c WHERE c.tenant_id = a.tenant_id AND c.id = a.record_id AND c.classification = 'restricted')
  OR EXISTS (SELECT 1 FROM knowledge_document d WHERE d.tenant_id = a.tenant_id AND d.id = a.record_id AND d.classification = 'restricted'));
-- For the worker, before it saves a quote. The record stays locked until then, so it cannot become restricted in between.
CREATE FUNCTION record_restricted(p_record uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DECLARE v_case text; v_document text;
  BEGIN
    SELECT classification INTO v_case FROM service_case WHERE tenant_id = current_tenant() AND id = p_record FOR SHARE;
    SELECT classification INTO v_document FROM knowledge_document WHERE tenant_id = current_tenant() AND id = p_record FOR SHARE;
    RETURN 'restricted' IN (coalesce(v_case, ''), coalesce(v_document, ''));
  END $$;
-- Restricting a record shares the organization's lock with workers. One that is ending this run holds the job and may be waiting for the approval, so this never waits for the job.
-- If the worker was only putting the job back to sleep, the run is woken when the approval's time ends instead. It is void all the same.
CREATE OR REPLACE FUNCTION wake_run() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN
    UPDATE outbox SET available_at = now() WHERE event_id IN (SELECT o.event_id FROM outbox o JOIN run r ON r.id = o.run_id WHERE o.run_id = NEW.run_id AND o.status = 'pending' AND r.status = 'waiting' FOR UPDATE OF o SKIP LOCKED);
    RETURN NULL;
  END $$;

-- Deciding and using each read the clock once, so an approval that ends in that very moment is refused instead of breaking a check.
CREATE OR REPLACE FUNCTION use_approval(p_id uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DECLARE v_now timestamptz := clock_timestamp();
  BEGIN
    UPDATE approval SET status = 'used', used_at = v_now WHERE id = p_id AND tenant_id = current_tenant() AND status = 'approved' AND expires_at > v_now;
    RETURN FOUND;
  END $$;
-- Whoever looks after the agent cannot decide what it proposes, and neither can the author of that version.
CREATE OR REPLACE FUNCTION decide_approval(p_id uuid, p_by uuid, p_approve boolean, p_reason text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DECLARE v_now timestamptz := clock_timestamp();
  BEGIN
    UPDATE approval a SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END, approver_id = p_by, reason = p_reason,
        decided_at = greatest(v_now, requested_at) -- A computer's clock can step back a little.
      WHERE a.id = p_id AND a.tenant_id = current_tenant() AND a.status = 'waiting' AND a.expires_at > greatest(v_now, a.requested_at)
        AND NOT EXISTS (SELECT 1 FROM agent_version v JOIN agent g ON g.id = v.agent_id WHERE v.id = a.agent_version_id AND p_by IN (v.author_id, g.owner_id));
    RETURN FOUND;
  END $$;

-- What an agent proposed also ends for good when its owner's role changes or their access ends.
CREATE OR REPLACE FUNCTION void_approvals() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DECLARE v_person uuid; v_tenant uuid;
  BEGIN
    IF TG_TABLE_NAME = 'platform_state' THEN UPDATE approval SET status = 'void', void_reason = 'platform_stopped' WHERE tenant_id = NEW.tenant_id AND status IN ('waiting','approved');
    ELSIF TG_TABLE_NAME = 'policy_version' THEN UPDATE approval SET status = 'void', void_reason = 'approval_mismatch' WHERE tenant_id = NEW.tenant_id AND status IN ('waiting','approved');
    ELSIF TG_TABLE_NAME = 'agent_version' THEN UPDATE approval SET status = 'void', void_reason = 'agent_not_active' WHERE agent_version_id = NEW.id AND status IN ('waiting','approved');
    ELSE
      -- A membership ends in one organization, an account in all of them.
      IF TG_TABLE_NAME = 'membership' THEN v_person := NEW.user_id; v_tenant := NEW.tenant_id; ELSE v_person := NEW.id; END IF;
      UPDATE approval a SET status = 'void', void_reason = CASE WHEN v_person IN (a.requested_by, a.approver_id) THEN 'approval_revoked' ELSE 'agent_not_active' END
        WHERE a.status IN ('waiting','approved') AND (v_tenant IS NULL OR a.tenant_id = v_tenant)
          AND (v_person IN (a.requested_by, a.approver_id) OR EXISTS (SELECT 1 FROM agent_version v JOIN agent g ON g.id = v.agent_id WHERE v.id = a.agent_version_id AND g.owner_id = v_person));
    END IF;
    RETURN NULL;
  END $$;

REVOKE ALL ON FUNCTION hide_approvals(), record_restricted(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION record_restricted(uuid) TO platform_worker;

-- Admins and operators never approve (docs/governance). An active policy that lets them is replaced by one without those rights. Nobody receives them instead, except that a reviewer
-- may activate policies if nobody else could, so the policy can still be changed. A policy this platform cannot read is left alone.
DO $$ DECLARE p policy_version; v_allow jsonb; BEGIN
  FOR p IN SELECT * FROM policy_version WHERE active AND jsonb_typeof(rules->'allow') = 'object' LOOP
    SELECT jsonb_object_agg(k, CASE WHEN k ~ '\.(approve|approve_risk|activate|decide)$' AND jsonb_typeof(v) = 'array'
        THEN (SELECT coalesce(jsonb_agg(r ORDER BY n) FILTER (WHERE r NOT IN ('"admin"', '"operator"')), '[]') FROM jsonb_array_elements(v) WITH ORDINALITY AS x(r, n)) ELSE v END)
      INTO v_allow FROM jsonb_each(p.rules->'allow') AS y(k, v);
    CONTINUE WHEN v_allow IS NULL OR v_allow = p.rules->'allow';
    IF v_allow->'policy.activate' = '[]' AND p.rules->'allow'->'policy.activate' <> '[]' THEN v_allow := v_allow || '{"policy.activate":["reviewer"]}'; END IF;
    UPDATE policy_version SET active = false WHERE id = p.id;
    INSERT INTO policy_version (tenant_id, version, rules, active, note, based_on)
      SELECT p.tenant_id, max(version) + 1, jsonb_set(p.rules, '{allow}', v_allow), true, 'Platform update: admins and operators no longer approve', p.version FROM policy_version WHERE tenant_id = p.tenant_id;
  END LOOP; END $$;
