-- Before migration 014, a file stricter than the saved document changed nothing. The only trace is a saved reply saying that the access differed,
-- not how. So every such document is treated as the strictest case: restricted, and readable only by those of its readers who manage documents, until a file or a reviewer settles it.
-- Replies from migration 014 on have "tightened" and were already acted on.
WITH doubtful AS (
  SELECT DISTINCT i.tenant_id, i.actor_id, item->>'documentId' AS id FROM idempotency i, jsonb_array_elements(CASE WHEN jsonb_typeof(i.response->'items') = 'array' THEN i.response->'items' END) item
  WHERE item->>'accessDiffers' = 'true' AND NOT item ? 'tightened'),
managers AS (SELECT tenant_id, ARRAY(SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(rules->'allow'->'document.manage') = 'array' THEN rules->'allow'->'document.manage' END)) AS roles FROM policy_version WHERE active),
narrowed AS (
  SELECT d.id, ARRAY(SELECT r FROM unnest(d.readers) r WHERE r = ANY(m.roles)) AS readers, (SELECT x.actor_id FROM doubtful x WHERE x.id = d.id::text AND x.tenant_id = d.tenant_id LIMIT 1) AS actor
  FROM knowledge_document d LEFT JOIN managers m USING (tenant_id) WHERE EXISTS (SELECT 1 FROM doubtful x WHERE x.id = d.id::text AND x.tenant_id = d.tenant_id))
-- With no such reader left, the document is taken out of use. Loading its file again brings it back.
UPDATE knowledge_document d SET classification = 'restricted', revision = d.revision + 1,
  readers = CASE WHEN cardinality(n.readers) > 0 THEN n.readers ELSE d.readers END,
  removed_at = CASE WHEN cardinality(n.readers) > 0 THEN d.removed_at ELSE coalesce(d.removed_at, now()) END,
  removed_by = CASE WHEN cardinality(n.readers) > 0 THEN d.removed_by ELSE coalesce(d.removed_by, n.actor) END
FROM narrowed n WHERE n.id = d.id;
