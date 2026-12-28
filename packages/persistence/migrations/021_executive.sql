-- Executive module: investment cases, costs recorded as removed, and the decision to scale, redesign or stop (modules/executive/README.md).

-- What a version says never changes: nobody is granted an update of it. Other thresholds or assumptions are a new version, which someone else must approve.
CREATE TABLE investment_case (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES organization, initiative_id uuid NOT NULL, version int NOT NULL CHECK (version > 0),
  content jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object'), baseline jsonb NOT NULL CHECK (jsonb_typeof(baseline) = 'object'),
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','approved','rejected','replaced')), author_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- `seen` is the hash of everything the person who decided was shown.
  decided_by uuid, decided_at timestamptz, reason text, seen text,
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, initiative_id, version), CHECK (decided_by <> author_id),
  CHECK (status NOT IN ('approved','rejected') OR decided_by IS NOT NULL), CHECK (status <> 'proposed' OR decided_by IS NULL),
  CHECK ((decided_by IS NULL) = (decided_at IS NULL)), CHECK ((decided_by IS NULL) = (reason IS NULL)), CHECK ((decided_by IS NULL) = (seen IS NULL)),
  FOREIGN KEY (tenant_id, initiative_id) REFERENCES initiative (tenant_id, id),
  FOREIGN KEY (tenant_id, author_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES membership (tenant_id, user_id));
CREATE UNIQUE INDEX one_open_case ON investment_case (tenant_id, initiative_id) WHERE status = 'proposed';
CREATE UNIQUE INDEX one_approved_case ON investment_case (tenant_id, initiative_id) WHERE status = 'approved';

-- One decision for each version, with the review exactly as it was shown. The database checks the hash itself.
CREATE TABLE investment_decision (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, case_id uuid NOT NULL UNIQUE, decision text NOT NULL CHECK (decision IN ('scale','redesign','stop')), reason text NOT NULL,
  review text NOT NULL, seen text NOT NULL CHECK (seen = encode(sha256(convert_to(review, 'UTF8')), 'hex')), decided_by uuid NOT NULL, decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (tenant_id, case_id) REFERENCES investment_case (tenant_id, id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES membership (tenant_id, user_id));

-- Cash counts only when a named cost was removed and a second person confirmed it. The reference is the budget line or contract, so one cost cannot be claimed twice.
CREATE TABLE removed_cost (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, initiative_id uuid NOT NULL, name text NOT NULL, reference text NOT NULL,
  reference_key text NOT NULL GENERATED ALWAYS AS (lower(regexp_replace(reference, '[^[:alnum:]]+', '', 'g'))) STORED CHECK (reference_key <> ''),
  monthly_cents bigint NOT NULL CHECK (monthly_cents BETWEEN 1 AND 1000000000000), removed_on date NOT NULL,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','confirmed','rejected')), author_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by uuid, decided_at timestamptz, reason text,
  UNIQUE (tenant_id, id), CHECK (decided_by <> author_id), CHECK ((status = 'proposed') = (decided_by IS NULL)), CHECK ((decided_by IS NULL) = (decided_at IS NULL)), CHECK ((decided_by IS NULL) = (reason IS NULL)),
  FOREIGN KEY (tenant_id, initiative_id) REFERENCES initiative (tenant_id, id),
  FOREIGN KEY (tenant_id, author_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES membership (tenant_id, user_id));
CREATE UNIQUE INDEX one_claim_for_a_cost ON removed_cost (tenant_id, reference_key) WHERE status = 'confirmed';

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['investment_case','investment_decision','removed_cost'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant())', t);
  END LOOP; END $$;
GRANT SELECT, INSERT ON investment_case, investment_decision, removed_cost TO platform_api;
GRANT UPDATE (status, decided_by, decided_at, reason, seen) ON investment_case TO platform_api;
GRANT UPDATE (status, decided_by, decided_at, reason) ON removed_cost TO platform_api;

-- Existing organizations get a new policy version with this module's actions, as migration 007 did. Older versions stay as they were.
DO $$ DECLARE p policy_version; BEGIN
  FOR p IN SELECT * FROM policy_version WHERE active AND jsonb_typeof(rules->'allow') = 'object' AND NOT rules->'allow' ? 'investment.read' LOOP
    UPDATE policy_version SET active = false WHERE id = p.id;
    INSERT INTO policy_version (tenant_id, version, rules, active, note, based_on)
      SELECT p.tenant_id, max(version) + 1, jsonb_set(p.rules, '{allow}', p.rules->'allow' || '{"investment.read":["admin","sponsor","reviewer","operator","auditor"],"investment.propose":["sponsor"],"investment.approve":["reviewer"],"investment.decide":["sponsor"]}'), true, 'Platform update: the Executive module', p.version
      FROM policy_version WHERE tenant_id = p.tenant_id;
  END LOOP; END $$;
