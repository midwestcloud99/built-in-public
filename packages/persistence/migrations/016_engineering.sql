-- Engineering module: contracts, release candidates and the evidence for them (modules/engineering/README.md). Nothing here deploys anything.

-- A contract as a server served it. The database checks the hash itself, so a stored contract cannot differ from its name.
CREATE TABLE api_contract (
  tenant_id uuid NOT NULL REFERENCES organization, hash text NOT NULL, version text NOT NULL, document text NOT NULL, first_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, hash), CHECK (hash = encode(sha256(convert_to(document, 'UTF8')), 'hex')));

-- What a candidate says never changes. A different commit, contract or statement is a new candidate.
CREATE TABLE release (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES organization, commit_sha text NOT NULL CHECK (commit_sha ~ '^[0-9a-f]{40}$'), summary text NOT NULL,
  contract_hash text NOT NULL, migrations jsonb NOT NULL CHECK (jsonb_typeof(migrations) = 'array'),
  -- The approved release it was compared with, and would be undone to. Null for the first one.
  baseline_id uuid, comparison jsonb, breaking_statement text,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','approved','turned_down')), author_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  -- Whoever approved it read exactly this evidence, and `seen` is the hash of everything they were shown.
  decided_by uuid, decided_at timestamptz, seen text, seen_evidence uuid[], accepted_breaking boolean,
  UNIQUE (tenant_id, id), CHECK (baseline_id <> id), CHECK ((baseline_id IS NULL) = (comparison IS NULL)),
  CHECK ((status = 'proposed') = (decided_by IS NULL)), CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
  CHECK (status <> 'approved' OR (decided_by <> author_id AND seen IS NOT NULL AND seen_evidence IS NOT NULL AND accepted_breaking IS NOT NULL)),
  FOREIGN KEY (tenant_id, contract_hash) REFERENCES api_contract (tenant_id, hash),
  FOREIGN KEY (tenant_id, baseline_id) REFERENCES release (tenant_id, id),
  FOREIGN KEY (tenant_id, author_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES membership (tenant_id, user_id));
CREATE UNIQUE INDEX one_release_for_a_commit ON release (tenant_id, commit_sha) WHERE status <> 'turned_down';

-- Evidence is added, never changed. A newer result of the same kind counts instead of the older one, and both stay.
CREATE TABLE release_evidence (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, release_id uuid NOT NULL, seq bigint GENERATED ALWAYS AS IDENTITY,
  kind text NOT NULL CHECK (kind IN ('contract','database','tests','typecheck','build','other')),
  -- Null when this platform saw it for itself. Otherwise a person said so, and nothing here checked it.
  reported_by uuid, outcome text NOT NULL CHECK (outcome IN ('recorded','passed','failed')),
  passed int CHECK (passed >= 0), failed int CHECK (failed >= 0), skipped int CHECK (skipped >= 0), command text, note text, created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind IN ('contract','database')) = (reported_by IS NULL)), CHECK ((reported_by IS NULL) = (outcome = 'recorded')), CHECK ((reported_by IS NULL) = (command IS NULL)),
  CHECK (kind <> 'tests' OR (passed IS NOT NULL AND failed IS NOT NULL AND skipped IS NOT NULL AND (outcome = 'passed') = (failed = 0 AND passed > 0))),
  FOREIGN KEY (tenant_id, release_id) REFERENCES release (tenant_id, id),
  FOREIGN KEY (tenant_id, reported_by) REFERENCES membership (tenant_id, user_id));
CREATE INDEX ON release_evidence (release_id, seq);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['api_contract','release','release_evidence'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant())', t);
  END LOOP; END $$;
GRANT SELECT, INSERT ON api_contract, release, release_evidence TO platform_api;
GRANT UPDATE (status, decided_by, decided_at, seen, seen_evidence, accepted_breaking) ON release TO platform_api;
-- Which database changes were applied is the same for every organization and holds no organization's data.
-- A function, so the table itself stays closed to the API as it was.
CREATE FUNCTION applied_migrations() RETURNS TABLE (name text, checksum text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS 'SELECT m.name, m.checksum FROM public.schema_migration m ORDER BY m.name';
REVOKE ALL ON FUNCTION applied_migrations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION applied_migrations() TO platform_api;

-- Existing organizations get a new policy version with this module's actions, as migration 007 did. Older versions stay as they were.
DO $$ DECLARE p policy_version; BEGIN
  FOR p IN SELECT * FROM policy_version WHERE active AND jsonb_typeof(rules->'allow') = 'object' AND NOT rules->'allow' ? 'release.read' LOOP
    UPDATE policy_version SET active = false WHERE id = p.id;
    INSERT INTO policy_version (tenant_id, version, rules, active, note, based_on)
      SELECT p.tenant_id, max(version) + 1, jsonb_set(p.rules, '{allow}', p.rules->'allow' || '{"release.read":["admin","sponsor","reviewer","operator","auditor"],"release.propose":["operator"],"release.report":["operator"],"release.approve":["reviewer"],"release.turn_down":["reviewer","operator"]}'), true, 'Platform update: the Engineering module', p.version
      FROM policy_version WHERE tenant_id = p.tenant_id;
  END LOOP; END $$;
