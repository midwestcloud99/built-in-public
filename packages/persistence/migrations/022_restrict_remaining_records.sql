-- Restricts the records that migrations 018 and 019 could not reach.

-- A refused row whose label was not "internal" was saved without its reference, so only the kept file can say which case it meant. A line of such a file that names a case of
-- this organization, and has no field that is exactly "internal", restricts that case. This reads lines, not CSV, and leans towards hiding.
WITH line AS (
  SELECT b.tenant_id, s.organization_code, l AS text FROM import_batch b JOIN data_source s USING (tenant_id), regexp_split_to_table(b.content, E'\r?\n') l
  WHERE b.status = 'loaded' AND EXISTS (SELECT 1 FROM import_row r WHERE r.tenant_id = b.tenant_id AND r.batch_id = b.id AND r.outcome = 'quarantined' AND r.reference IS NULL)
    AND l !~ '(^|,)"?internal"?(,|$)'),
named AS (SELECT DISTINCT tenant_id, word FROM line, regexp_split_to_table(text, '[^A-Za-z0-9-]+') word WHERE organization_code = ANY(regexp_split_to_array(text, '[^A-Za-z0-9-]+')))
UPDATE service_case c SET classification = 'restricted' FROM named n WHERE c.classification = 'internal' AND n.tenant_id = c.tenant_id AND n.word = c.reference;

-- A mapping proposed for a file without a header holds that file's first row. It could never be approved.
UPDATE data_mapping m SET status = 'replaced', fields = (SELECT jsonb_object_agg(k, 'hidden column') FROM jsonb_object_keys(m.fields) k)
  WHERE m.status <> 'approved' AND EXISTS (SELECT 1 FROM import_batch b WHERE b.tenant_id = m.tenant_id AND b.layout = m.layout AND b.status = 'held' AND b.columns[1] = 'hidden column 1');

-- With no usable policy, 019 took a document out of use but left its old readers, and loading it again starts from those. Reviewers manage documents by default.
UPDATE knowledge_document d SET readers = '{reviewer}', revision = d.revision + 1 WHERE d.removed_at IS NOT NULL AND d.classification = 'restricted' AND d.readers <> '{reviewer}'
  AND NOT EXISTS (SELECT 1 FROM policy_version p WHERE p.tenant_id = d.tenant_id AND p.active AND jsonb_typeof(p.rules->'allow'->'document.manage') = 'array' AND p.rules->'allow'->'document.manage' ?| d.readers)
  AND EXISTS (SELECT 1 FROM idempotency i, jsonb_array_elements(CASE WHEN jsonb_typeof(i.response->'items') = 'array' THEN i.response->'items' END) item
    WHERE i.tenant_id = d.tenant_id AND item->>'documentId' = d.id::text AND item->>'accessDiffers' = 'true' AND NOT item ? 'tightened');
