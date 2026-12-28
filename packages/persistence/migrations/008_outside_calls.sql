-- Calls outside the database (docs/adr/0004-outside-calls.md).

-- Goes up with every claim and never down, unlike attempts. A worker that lost its job cannot save under an old number.
ALTER TABLE outbox ADD COLUMN claim int NOT NULL DEFAULT 0;
DROP FUNCTION claim_job(int);
CREATE FUNCTION claim_job(p_lease_ms int) RETURNS TABLE (event_id uuid, tenant_id uuid, run_id uuid, attempts int, claim int)
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE outbox o SET attempts = o.attempts + 1, claim = o.claim + 1, available_at = now() + p_lease_ms * interval '1 millisecond'
  WHERE o.event_id = (SELECT x.event_id FROM outbox x WHERE x.status = 'pending' AND x.available_at <= now()
    ORDER BY x.available_at FOR UPDATE SKIP LOCKED LIMIT 1)
  RETURNING o.event_id, o.tenant_id, o.run_id, o.attempts, o.claim $$;
REVOKE ALL ON FUNCTION claim_job(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_job(int) TO platform_worker;

CREATE TABLE outside_call (
  tenant_id uuid NOT NULL, run_id uuid NOT NULL, step text NOT NULL CHECK (step ~ '^[a-z][a-z0-9_]{0,59}$'), name text NOT NULL,
  key uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(), request jsonb NOT NULL,
  -- started: sent, or about to be; the outcome is not known yet. unknown: it never will be.
  status text NOT NULL DEFAULT 'started' CHECK (status IN ('started','succeeded','refused','not_made','unknown')),
  result jsonb, started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
  PRIMARY KEY (run_id, step), FOREIGN KEY (tenant_id, run_id) REFERENCES run (tenant_id, id));
ALTER TABLE outside_call ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON outside_call USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT ON outside_call TO platform_api, platform_worker;
GRANT INSERT (tenant_id, run_id, step, name, request), UPDATE (status, result, started_at, finished_at) ON outside_call TO platform_worker;
