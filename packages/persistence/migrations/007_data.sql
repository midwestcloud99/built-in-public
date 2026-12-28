-- Data Platform module: files, column mappings, row outcomes and the case fields they fill (modules/data/README.md).

-- What an organization is called in its own export. Without a row here, nothing can be imported.
CREATE TABLE data_source (tenant_id uuid PRIMARY KEY REFERENCES organization, organization_code text NOT NULL UNIQUE CHECK (organization_code ~ '^[a-z0-9-]{1,40}$'));

-- Which column fills which field, for files with exactly these columns. `layout` is the hash of the sorted column names.
-- Version 1 is the standard format in modules/data/fields.ts and has no row. A proposal is never edited, only replaced.
CREATE TABLE data_mapping (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, version int NOT NULL CHECK (version > 1), layout text NOT NULL, fields jsonb NOT NULL,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','approved','replaced')), proposed_by uuid NOT NULL, approved_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(), approved_at timestamptz, UNIQUE (tenant_id, id), UNIQUE (tenant_id, version),
  CHECK (approved_by <> proposed_by), CHECK ((status = 'approved') = (approved_by IS NOT NULL)), CHECK ((approved_by IS NULL) = (approved_at IS NULL)),
  FOREIGN KEY (tenant_id, proposed_by) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, approved_by) REFERENCES membership (tenant_id, user_id));
CREATE UNIQUE INDEX one_open_mapping ON data_mapping (tenant_id, layout) WHERE status = 'proposed';
CREATE UNIQUE INDEX one_approved_mapping ON data_mapping (tenant_id, layout) WHERE status = 'approved';

-- One upload, with the text exactly as received, so a held file can be loaded later and any row can be checked against its source.
CREATE TABLE import_batch (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, file_name text NOT NULL, content text NOT NULL,
  file_hash text NOT NULL CHECK (file_hash = encode(sha256(convert_to(content, 'UTF8')), 'hex')),
  columns text[] NOT NULL, layout text NOT NULL, file_rows int NOT NULL CHECK (file_rows > 0),
  status text NOT NULL CHECK (status IN ('held','loaded')), mapping_id uuid, imported_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), loaded_at timestamptz, UNIQUE (tenant_id, id),
  CHECK ((status = 'loaded') = (loaded_at IS NOT NULL)), CHECK (status = 'loaded' OR mapping_id IS NULL),
  FOREIGN KEY (tenant_id, mapping_id) REFERENCES data_mapping (tenant_id, id),
  FOREIGN KEY (tenant_id, imported_by) REFERENCES membership (tenant_id, user_id));
CREATE INDEX ON import_batch (tenant_id, created_at DESC, id DESC);
CREATE INDEX ON import_batch (tenant_id, layout) WHERE status = 'held';

-- Null for the foundation's seeded cases, which did not come from a file.
ALTER TABLE service_case ADD COLUMN opened_at timestamptz, ADD COLUMN first_assigned_at timestamptz, ADD COLUMN reassignments int CHECK (reassignments >= 0),
  ADD COLUMN triage_minutes int CHECK (triage_minutes >= 0), ADD COLUMN classification text CHECK (classification IN ('internal','restricted')),
  ADD CHECK (first_assigned_at >= opened_at), ADD UNIQUE (tenant_id, id);

-- What happened to every row of every loaded file. An accepted row names the case it created, a duplicate the case it repeats.
CREATE TABLE import_row (
  tenant_id uuid NOT NULL, batch_id uuid NOT NULL, row_number int NOT NULL, outcome text NOT NULL CHECK (outcome IN ('accepted','duplicate','quarantined')),
  reference text, reason text, detail text, case_id uuid, PRIMARY KEY (tenant_id, batch_id, row_number),
  CHECK ((outcome = 'quarantined') = (reason IS NOT NULL)), CHECK ((outcome = 'quarantined') = (case_id IS NULL)),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES import_batch (tenant_id, id),
  FOREIGN KEY (tenant_id, case_id) REFERENCES service_case (tenant_id, id));
CREATE UNIQUE INDEX one_source_row ON import_row (tenant_id, case_id) WHERE outcome = 'accepted';

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['data_source','data_mapping','import_batch','import_row'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant())', t);
  END LOOP; END $$;

GRANT SELECT ON data_source TO platform_api;
GRANT SELECT, INSERT ON data_mapping, import_batch, import_row, service_case TO platform_api;
GRANT UPDATE (status, approved_by, approved_at) ON data_mapping TO platform_api;
GRANT UPDATE (status, mapping_id, loaded_at) ON import_batch TO platform_api;
-- Enough for a later task to read cases with their source, but not the uploaded text.
GRANT SELECT ON data_mapping, import_row TO platform_worker;
GRANT SELECT (id, tenant_id, file_name, file_hash, mapping_id, status) ON import_batch TO platform_worker;

-- Existing organizations get a new policy version with this module's actions, as migration 004 did. Older versions stay as they were.
DO $$ DECLARE p policy_version; BEGIN
  FOR p IN SELECT * FROM policy_version WHERE active AND jsonb_typeof(rules->'allow') = 'object' AND NOT rules->'allow' ? 'data.import' LOOP
    UPDATE policy_version SET active = false WHERE id = p.id;
    INSERT INTO policy_version (tenant_id, version, rules, active, note, based_on)
      SELECT p.tenant_id, max(version) + 1, jsonb_set(p.rules, '{allow}', p.rules->'allow' || '{"data.read":["admin","sponsor","reviewer","operator","auditor"],"data.import":["operator"],"mapping.propose":["operator"],"mapping.approve":["reviewer"]}'), true, 'Platform update: the Data module', p.version
      FROM policy_version WHERE tenant_id = p.tenant_id;
  END LOOP; END $$;
