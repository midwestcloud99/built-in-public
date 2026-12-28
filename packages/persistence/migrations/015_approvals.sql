-- A person approves one exact change, once, for a limited time, and the run waits for them (docs/adr/0007-approvals.md).
ALTER TABLE run DROP CONSTRAINT run_status_check, ADD CONSTRAINT run_status_check CHECK (status IN ('queued','running','waiting','completed','failed','cancelled','denied'));

-- What was asked never changes: nobody is granted an update of it. One per run, because an approved change is the last thing a run does.
CREATE TABLE approval (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, run_id uuid NOT NULL UNIQUE,
  action text NOT NULL, record_id uuid NOT NULL, revision text NOT NULL CHECK (length(revision) BETWEEN 1 AND 200),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'), payload_hash text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'), source text,
  agent_version_id uuid, policy_version int NOT NULL, requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL DEFAULT now() + interval '30 minutes',
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','approved','rejected','used','expired','void')), void_reason text,
  approver_id uuid, reason text, decided_at timestamptz, used_at timestamptz,
  CHECK (expires_at <= requested_at + interval '30 minutes'), CHECK (decided_at >= requested_at), CHECK (approver_id <> requested_by),
  CHECK (status NOT IN ('approved','rejected','used') OR (approver_id IS NOT NULL AND reason IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (decided_at < expires_at), CHECK (used_at < expires_at), CHECK ((status = 'used') = (used_at IS NOT NULL)), CHECK ((status = 'void') = (void_reason IS NOT NULL)),
  FOREIGN KEY (tenant_id, run_id) REFERENCES run (tenant_id, id),
  FOREIGN KEY (tenant_id, agent_version_id) REFERENCES agent_version (tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, approver_id) REFERENCES membership (tenant_id, user_id));
CREATE INDEX ON approval (tenant_id, requested_by, requested_at);
CREATE INDEX approval_open ON approval (tenant_id) WHERE status IN ('waiting','approved');
ALTER TABLE approval ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON approval USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT ON approval TO platform_api, platform_worker;
GRANT INSERT (id, tenant_id, run_id, action, record_id, revision, payload, payload_hash, source, agent_version_id, policy_version, requested_by) ON approval TO platform_worker;

-- Locks the run first, as the worker does, so deciding, expiring and using one approval happen one after another.
CREATE FUNCTION lock_approval(p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN PERFORM 1 FROM run r WHERE r.tenant_id = current_tenant() AND r.id = (SELECT a.run_id FROM approval a WHERE a.id = p_id AND a.tenant_id = current_tenant()) FOR UPDATE; END $$;
CREATE FUNCTION decide_approval(p_id uuid, p_by uuid, p_approve boolean, p_reason text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN
    UPDATE approval a SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END, approver_id = p_by, reason = p_reason,
        decided_at = greatest(clock_timestamp(), requested_at) -- A computer's clock can step back a little.
     
      WHERE a.id = p_id AND a.tenant_id = current_tenant() AND a.status = 'waiting' AND a.expires_at > clock_timestamp()
        AND NOT EXISTS (SELECT 1 FROM agent_version v WHERE v.id = a.agent_version_id AND v.author_id = p_by);
    RETURN FOUND;
  END $$;
-- True for one caller only. Called in the transaction that saves the change.
CREATE FUNCTION use_approval(p_id uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN
    UPDATE approval SET status = 'used', used_at = clock_timestamp() WHERE id = p_id AND tenant_id = current_tenant() AND status = 'approved' AND expires_at > clock_timestamp();
    RETURN FOUND;
  END $$;

-- An unused approval ends for good when what it rests on changes. Undoing that change does not bring it back.
-- These run inside the change itself, which holds the organization's lock alone, so no approval is decided or used at the same moment.
CREATE FUNCTION void_approvals() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN
    IF TG_TABLE_NAME = 'platform_state' THEN UPDATE approval SET status = 'void', void_reason = 'platform_stopped' WHERE tenant_id = NEW.tenant_id AND status IN ('waiting','approved');
    ELSIF TG_TABLE_NAME = 'policy_version' THEN UPDATE approval SET status = 'void', void_reason = 'approval_mismatch' WHERE tenant_id = NEW.tenant_id AND status IN ('waiting','approved');
    ELSIF TG_TABLE_NAME = 'agent_version' THEN UPDATE approval SET status = 'void', void_reason = 'agent_not_active' WHERE agent_version_id = NEW.id AND status IN ('waiting','approved');
    ELSIF TG_TABLE_NAME = 'membership' THEN UPDATE approval SET status = 'void', void_reason = 'approval_revoked' WHERE NEW.user_id IN (requested_by, approver_id) AND status IN ('waiting','approved');
    ELSE UPDATE approval SET status = 'void', void_reason = 'approval_revoked' WHERE NEW.id IN (requested_by, approver_id) AND status IN ('waiting','approved'); END IF;
    RETURN NULL;
  END $$;
CREATE TRIGGER approvals_void AFTER UPDATE OF stopped ON platform_state FOR EACH ROW WHEN (NEW.stopped) EXECUTE FUNCTION void_approvals();
CREATE TRIGGER approvals_void AFTER UPDATE OF active ON policy_version FOR EACH ROW WHEN (OLD.active AND NOT NEW.active) EXECUTE FUNCTION void_approvals();
CREATE TRIGGER approvals_void AFTER UPDATE OF status ON agent_version FOR EACH ROW WHEN (NEW.status <> 'active') EXECUTE FUNCTION void_approvals();
CREATE TRIGGER approvals_void AFTER UPDATE OF role, status ON membership FOR EACH ROW WHEN (NEW.role <> OLD.role OR NEW.status <> 'active') EXECUTE FUNCTION void_approvals();
CREATE TRIGGER approvals_void AFTER UPDATE OF status ON app_user FOR EACH ROW WHEN (NEW.status <> 'active') EXECUTE FUNCTION void_approvals();

-- A run that ends, for whatever reason, leaves no approval open.
CREATE FUNCTION end_approval() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN
    UPDATE approval SET status = CASE WHEN NEW.reason_code = 'approval_expired' THEN 'expired' ELSE 'void' END, void_reason = CASE WHEN NEW.reason_code = 'approval_expired' THEN NULL ELSE coalesce(NEW.reason_code, 'run_ended') END
      WHERE run_id = NEW.id AND status IN ('waiting','approved');
    RETURN NULL;
  END $$;
CREATE TRIGGER run_ended AFTER UPDATE OF status ON run FOR EACH ROW WHEN (NEW.status IN ('completed','failed','cancelled','denied')) EXECUTE FUNCTION end_approval();

-- A waiting run's job sleeps until its approval ends, or until this wakes it. In the same transaction as the decision, so no wake-up is lost.
CREATE FUNCTION wake_run() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN
    UPDATE outbox SET available_at = now() WHERE run_id = NEW.run_id AND status = 'pending' AND EXISTS (SELECT 1 FROM run r WHERE r.id = NEW.run_id AND r.status = 'waiting');
    RETURN NULL;
  END $$;
CREATE TRIGGER approval_settled AFTER UPDATE OF status ON approval FOR EACH ROW WHEN (NEW.status IN ('approved','rejected','void')) EXECUTE FUNCTION wake_run();

REVOKE ALL ON FUNCTION lock_approval(uuid), decide_approval(uuid, uuid, boolean, text), use_approval(uuid), void_approvals(), end_approval(), wake_run() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lock_approval(uuid), decide_approval(uuid, uuid, boolean, text) TO platform_api;
GRANT EXECUTE ON FUNCTION use_approval(uuid) TO platform_worker;

DO $$ DECLARE p policy_version; BEGIN
  FOR p IN SELECT * FROM policy_version WHERE active AND jsonb_typeof(rules->'allow') = 'object' AND NOT rules->'allow' ? 'approval.decide' LOOP
    UPDATE policy_version SET active = false WHERE id = p.id;
    INSERT INTO policy_version (tenant_id, version, rules, active, note, based_on)
      SELECT p.tenant_id, max(version) + 1, jsonb_set(p.rules, '{allow}', p.rules->'allow' || '{"approval.read":["admin","sponsor","reviewer","operator","auditor"],"approval.decide":["reviewer"]}'), true, 'Platform update: approvals of single changes', p.version
      FROM policy_version WHERE tenant_id = p.tenant_id;
  END LOOP; END $$;
