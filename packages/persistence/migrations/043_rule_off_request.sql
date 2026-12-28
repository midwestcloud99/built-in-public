-- Switching an inspection rule off takes two people. One asks, and a different person approves; until then the rule goes on inspecting.
-- Switching a rule on needs nobody else, because it only makes the gateway stricter.
CREATE TABLE inspection_rule_request (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES organization, rule text NOT NULL CHECK (rule IN ('honey_token','secret_in_prompt','instruction_in_content')),
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','approved','withdrawn')),
  requested_by uuid NOT NULL, requested_at timestamptz NOT NULL DEFAULT now(), decided_by uuid, decided_at timestamptz,
  CHECK ((status = 'waiting') = (decided_by IS NULL)), CHECK ((decided_by IS NULL) = (decided_at IS NULL)), CHECK (status <> 'approved' OR decided_by <> requested_by),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES membership (tenant_id, user_id));
-- One open request for a rule at a time.
CREATE UNIQUE INDEX inspection_rule_request_waiting ON inspection_rule_request (tenant_id, rule) WHERE status = 'waiting';
ALTER TABLE inspection_rule_request ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON inspection_rule_request USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT, INSERT ON inspection_rule_request TO platform_api;
GRANT UPDATE (status, decided_by, decided_at) ON inspection_rule_request TO platform_api;

-- The database looks for the approval once more, by itself: a rule goes off only in the transaction in which a second person approved the request, and in that person's name.
CREATE FUNCTION require_rule_off_approval() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
  BEGIN
    IF NOT NEW.enabled AND (TG_OP = 'INSERT' OR OLD.enabled) THEN
      PERFORM 1 FROM inspection_rule_request q WHERE q.tenant_id = NEW.tenant_id AND q.rule = NEW.rule AND q.status = 'approved' AND q.decided_by = NEW.set_by AND q.decided_by <> q.requested_by AND q.decided_at = now();
      IF NOT FOUND THEN RAISE 'An inspection rule is switched off only by a request that a second person approved'; END IF;
    END IF;
    RETURN NEW;
  END $$;
REVOKE ALL ON FUNCTION require_rule_off_approval() FROM PUBLIC;
CREATE TRIGGER rule_off_needs_approval BEFORE INSERT OR UPDATE ON inspection_rule FOR EACH ROW EXECUTE FUNCTION require_rule_off_approval();
