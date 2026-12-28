-- Tenant rows are protected three ways: application checks, composite foreign keys, and row-level security.
-- platform_api and platform_worker are created by scripts/local.ts; neither owns tables or bypasses RLS.
CREATE TABLE organization (id uuid PRIMARY KEY, name text NOT NULL UNIQUE);
CREATE TABLE app_user (
  id uuid PRIMARY KEY, email text NOT NULL UNIQUE CHECK (email = lower(email)), name text NOT NULL,
  password_hash text NOT NULL, status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')));
-- One organization per user.
CREATE TABLE membership (
  tenant_id uuid NOT NULL REFERENCES organization, user_id uuid NOT NULL UNIQUE REFERENCES app_user,
  role text NOT NULL CHECK (role IN ('admin','sponsor','reviewer','operator','auditor')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')), PRIMARY KEY (tenant_id, user_id));
CREATE TABLE session (
  token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES app_user,
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL, revoked_at timestamptz);
CREATE TABLE policy_version (
  tenant_id uuid NOT NULL REFERENCES organization, version int NOT NULL, rules jsonb NOT NULL,
  active boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (tenant_id, version));
CREATE UNIQUE INDEX one_active_policy ON policy_version (tenant_id) WHERE active;
CREATE TABLE policy_decision (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, actor_id uuid NOT NULL, action text NOT NULL, resource_id uuid,
  outcome text NOT NULL CHECK (outcome IN ('allow','deny')), reason_code text NOT NULL, policy_version int,
  correlation_id text NOT NULL, decided_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, actor_id) REFERENCES membership (tenant_id, user_id));
CREATE INDEX ON policy_decision (tenant_id, decided_at DESC);
CREATE TABLE initiative (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, title text NOT NULL, problem text NOT NULL,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','approved')), version int NOT NULL DEFAULT 1,
  created_by uuid NOT NULL, approved_by uuid, evidence_mode text NOT NULL DEFAULT 'synthetic' CHECK (evidence_mode = 'synthetic'),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE (tenant_id, id),
  CHECK ((status = 'approved') = (approved_by IS NOT NULL)),
  FOREIGN KEY (tenant_id, created_by) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, approved_by) REFERENCES membership (tenant_id, user_id));
CREATE TABLE run (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, initiative_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('queued','running','completed','failed','cancelled','denied')),
  reason_code text, policy_version int, trace_id text NOT NULL, correlation_id text NOT NULL, created_by uuid NOT NULL,
  version int NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id), FOREIGN KEY (tenant_id, initiative_id) REFERENCES initiative (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES membership (tenant_id, user_id));
CREATE TABLE event (
  seq bigint GENERATED ALWAYS AS IDENTITY, event_id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES organization,
  initiative_id uuid, run_id uuid, envelope jsonb NOT NULL,
  FOREIGN KEY (tenant_id, initiative_id) REFERENCES initiative (tenant_id, id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES run (tenant_id, id));
CREATE INDEX ON event (tenant_id, run_id, seq);
CREATE TABLE outbox (
  event_id uuid PRIMARY KEY REFERENCES event, tenant_id uuid NOT NULL, run_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','dead')), attempts int NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(), last_error text,
  FOREIGN KEY (tenant_id, run_id) REFERENCES run (tenant_id, id));
CREATE INDEX ON outbox (available_at) WHERE status = 'pending';
CREATE TABLE effect_receipt (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, run_id uuid NOT NULL, kind text NOT NULL, result jsonb NOT NULL,
  committed_at timestamptz NOT NULL DEFAULT now(), UNIQUE (run_id, kind),
  FOREIGN KEY (tenant_id, run_id) REFERENCES run (tenant_id, id));
CREATE TABLE service_case (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES organization, reference text NOT NULL, category text NOT NULL,
  summary text NOT NULL, UNIQUE (tenant_id, reference));
CREATE TABLE idempotency (
  tenant_id uuid NOT NULL REFERENCES organization, actor_id uuid NOT NULL, key text NOT NULL, request_hash text NOT NULL,
  status int, response jsonb, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (tenant_id, actor_id, key));

-- An unset tenant yields NULL, which matches no rows.
CREATE FUNCTION current_tenant() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['membership','policy_version','policy_decision','initiative','run','event','outbox','effect_receipt','service_case','idempotency'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant())', t);
  END LOOP; END $$;

-- The only lookups allowed before a tenant is known. Each returns the caller's own principal and nothing else.
CREATE FUNCTION find_login(p_email text) RETURNS TABLE (user_id uuid, password_hash text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u.id, u.password_hash FROM app_user u JOIN membership m ON m.user_id = u.id
  WHERE u.email = lower(p_email) AND u.status = 'active' AND m.status = 'active' $$;
CREATE FUNCTION resolve_session(p_hash text) RETURNS TABLE (user_id uuid, name text, tenant_id uuid, tenant_name text, role text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u.id, u.name, o.id, o.name, m.role FROM session s JOIN app_user u ON u.id = s.user_id
  JOIN membership m ON m.user_id = u.id JOIN organization o ON o.id = m.tenant_id
  WHERE s.token_hash = p_hash AND s.revoked_at IS NULL AND s.expires_at > now() AND u.status = 'active' AND m.status = 'active' $$;
-- Leases one job. A worker that dies leaves the lease to expire, and the job is claimed again.
CREATE FUNCTION claim_job(p_lease_ms int) RETURNS TABLE (event_id uuid, tenant_id uuid, run_id uuid, attempts int)
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE outbox o SET attempts = o.attempts + 1, available_at = now() + p_lease_ms * interval '1 millisecond'
  WHERE o.event_id = (SELECT x.event_id FROM outbox x WHERE x.status = 'pending' AND x.available_at <= now()
    ORDER BY x.available_at FOR UPDATE SKIP LOCKED LIMIT 1)
  RETURNING o.event_id, o.tenant_id, o.run_id, o.attempts $$;
REVOKE ALL ON FUNCTION find_login(text), resolve_session(text), claim_job(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION find_login(text), resolve_session(text) TO platform_api;
GRANT EXECUTE ON FUNCTION claim_job(int) TO platform_worker;

GRANT USAGE ON SCHEMA public TO platform_api, platform_worker;
GRANT SELECT (id, name, status) ON app_user TO platform_api, platform_worker;
GRANT SELECT ON membership, policy_version, initiative, run, event, effect_receipt TO platform_api, platform_worker;
GRANT INSERT ON session TO platform_api;
GRANT SELECT (token_hash), UPDATE (revoked_at) ON session TO platform_api;
GRANT SELECT, INSERT ON policy_decision TO platform_api;
GRANT INSERT ON policy_decision TO platform_worker;
GRANT INSERT ON initiative, run, outbox TO platform_api;
GRANT UPDATE (status, approved_by, version, updated_at) ON initiative TO platform_api;
GRANT INSERT ON event TO platform_api, platform_worker;
GRANT SELECT, INSERT, UPDATE ON idempotency TO platform_api;
GRANT UPDATE (status, reason_code, version, updated_at) ON run TO platform_worker;
GRANT SELECT, UPDATE (status, last_error, available_at) ON outbox TO platform_worker;
GRANT SELECT ON service_case TO platform_worker;
GRANT INSERT ON effect_receipt TO platform_worker;
