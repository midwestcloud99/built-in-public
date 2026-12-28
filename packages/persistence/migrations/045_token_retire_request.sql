-- Retiring a honey token takes two people, as switching an inspection rule off does (043): the gateway stops looking for that marker, which is the same thing one token at a time.
-- One asks, and a different person approves; until then the token is looked for.
ALTER TABLE honey_token ADD UNIQUE (tenant_id, id);
CREATE TABLE honey_token_retire_request (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES organization, token_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','approved','withdrawn')),
  requested_by uuid NOT NULL, requested_at timestamptz NOT NULL DEFAULT now(), decided_by uuid, decided_at timestamptz,
  CHECK ((status = 'waiting') = (decided_by IS NULL)), CHECK ((decided_by IS NULL) = (decided_at IS NULL)), CHECK (status <> 'approved' OR decided_by <> requested_by),
  FOREIGN KEY (tenant_id, token_id) REFERENCES honey_token (tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES membership (tenant_id, user_id));
-- One open request for a token at a time.
CREATE UNIQUE INDEX honey_token_retire_request_waiting ON honey_token_retire_request (tenant_id, token_id) WHERE status = 'waiting';
ALTER TABLE honey_token_retire_request ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON honey_token_retire_request USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT, INSERT ON honey_token_retire_request TO platform_api;
GRANT UPDATE (status, decided_by, decided_at) ON honey_token_retire_request TO platform_api;

-- The database looks for the approval once more, by itself: a token is retired only in the transaction in which a second person approved the request, and in that person's name.
-- A touch that the worker counts changes nothing here, so it never reads the requests.
CREATE FUNCTION require_retirement_approval() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
  BEGIN
    IF NEW.retired_at IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.retired_at IS NULL) THEN
      PERFORM 1 FROM honey_token_retire_request q WHERE q.tenant_id = NEW.tenant_id AND q.token_id = NEW.id AND q.status = 'approved' AND q.decided_by = NEW.retired_by AND q.decided_by <> q.requested_by AND q.decided_at = now();
      IF NOT FOUND THEN RAISE 'A honey token is retired only by a request that a second person approved'; END IF;
    END IF;
    RETURN NEW;
  END $$;
REVOKE ALL ON FUNCTION require_retirement_approval() FROM PUBLIC;
CREATE TRIGGER retirement_needs_approval BEFORE INSERT OR UPDATE ON honey_token FOR EACH ROW EXECUTE FUNCTION require_retirement_approval();
