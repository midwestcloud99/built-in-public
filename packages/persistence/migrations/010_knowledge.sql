-- Knowledge Platform module: documents, their versions and passages, and who may read them (modules/knowledge/README.md).

-- `readers` is the access list: the roles that may read any version of the document. It is checked inside every search and again when a passage is opened.
-- `revision` goes up with every change, so a change can name what the person was looking at.
CREATE TABLE knowledge_document (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES organization, code text NOT NULL CHECK (code ~ '^[A-Z]{2,6}-[A-Z]{2,6}-[0-9]{2,4}$'),
  classification text NOT NULL CHECK (classification IN ('internal','restricted')),
  readers text[] NOT NULL CHECK (cardinality(readers) > 0 AND readers <@ ARRAY['admin','sponsor','reviewer','operator','auditor']),
  version int NOT NULL CHECK (version > 0), revision int NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz, removed_by uuid, UNIQUE (tenant_id, id), CHECK ((removed_at IS NULL) = (removed_by IS NULL)),
  FOREIGN KEY (tenant_id, removed_by) REFERENCES membership (tenant_id, user_id));
CREATE UNIQUE INDEX one_document_per_code ON knowledge_document (tenant_id, code) WHERE removed_at IS NULL;

-- Versions and passages are only ever added, so an older citation keeps showing what was quoted.
CREATE TABLE knowledge_version (
  tenant_id uuid NOT NULL, document_id uuid NOT NULL, version int NOT NULL, title text NOT NULL, source text NOT NULL,
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'), loaded_by uuid NOT NULL, loaded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, document_id, version), FOREIGN KEY (tenant_id, document_id) REFERENCES knowledge_document (tenant_id, id),
  FOREIGN KEY (tenant_id, loaded_by) REFERENCES membership (tenant_id, user_id));
ALTER TABLE knowledge_document ADD FOREIGN KEY (tenant_id, id, version) REFERENCES knowledge_version (tenant_id, document_id, version) DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE knowledge_passage (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, document_id uuid NOT NULL, version int NOT NULL, number int NOT NULL CHECK (number > 0),
  body text NOT NULL, words tsvector NOT NULL GENERATED ALWAYS AS (to_tsvector('pg_catalog.english', body)) STORED,
  UNIQUE (tenant_id, document_id, version, number), FOREIGN KEY (tenant_id, document_id, version) REFERENCES knowledge_version (tenant_id, document_id, version));

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['knowledge_document','knowledge_version','knowledge_passage'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant())', t);
  END LOOP; END $$;

GRANT SELECT, INSERT ON knowledge_document, knowledge_version, knowledge_passage TO platform_api;
GRANT UPDATE (readers, version, revision, removed_at, removed_by) ON knowledge_document TO platform_api;
-- For later tasks, through modules/knowledge/read.ts.
GRANT SELECT ON knowledge_document, knowledge_version, knowledge_passage TO platform_worker;

-- Existing organizations get a new policy version with this module's actions, as migration 007 did. Older versions stay as they were.
DO $$ DECLARE p policy_version; BEGIN
  FOR p IN SELECT * FROM policy_version WHERE active AND jsonb_typeof(rules->'allow') = 'object' AND NOT rules->'allow' ? 'document.read' LOOP
    UPDATE policy_version SET active = false WHERE id = p.id;
    INSERT INTO policy_version (tenant_id, version, rules, active, note, based_on)
      SELECT p.tenant_id, max(version) + 1, jsonb_set(p.rules, '{allow}', p.rules->'allow' || '{"document.read":["admin","sponsor","reviewer","operator","auditor"],"library.read":["admin","reviewer","auditor"],"document.manage":["reviewer"]}'), true, 'Platform update: the Knowledge module', p.version
      FROM policy_version WHERE tenant_id = p.tenant_id;
  END LOOP; END $$;
