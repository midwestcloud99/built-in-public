-- A row can call a case restricted before the case exists, for instance when its date is bad. That is now remembered, so a later row cannot make the case readable.
-- The first row that said so is kept, to say why. Nothing in the platform can remove or change it, or the file it came from.
CREATE TABLE case_restriction (
  tenant_id uuid NOT NULL, reference text NOT NULL CHECK (reference ~ '^[A-Z0-9][A-Z0-9-]{0,39}$'), batch_id uuid NOT NULL, row_number int NOT NULL CHECK (row_number > 1),
  PRIMARY KEY (tenant_id, reference), FOREIGN KEY (tenant_id, batch_id) REFERENCES import_batch (tenant_id, id));
ALTER TABLE case_restriction ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON case_restriction USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT, INSERT ON case_restriction TO platform_api;

-- The files loaded until now, read as migration 029 did. The header is row 1.
WITH value AS (
  SELECT b.id, f.n, f.m[2] <> ',' AS ends, CASE WHEN f.m[1] LIKE '"%' THEN replace(substr(f.m[1], 2, length(f.m[1]) - 2), '""', '"') ELSE f.m[1] END AS v
  FROM import_batch b, regexp_matches(b.content || E'\n', '("(?:[^"]|"")*"|[^",\r\n]*)(,|\r\n|\r|\n)', 'g') WITH ORDINALITY AS f(m, n) WHERE b.status = 'loaded'),
numbered AS (SELECT id, n, v, count(*) FILTER (WHERE ends) OVER (PARTITION BY id ORDER BY n ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS line FROM value),
line AS (SELECT id, line + 1 AS number, array_agg(v ORDER BY n) AS v FROM numbered GROUP BY id, line)
INSERT INTO case_restriction (tenant_id, reference, batch_id, row_number)
  SELECT DISTINCT ON (b.tenant_id, r.reference) b.tenant_id, r.reference, b.id, l.number
  FROM line l JOIN import_batch b USING (id) JOIN data_source s ON s.tenant_id = b.tenant_id LEFT JOIN data_mapping m ON m.id = b.mapping_id
    CROSS JOIN LATERAL (SELECT l.v[array_position(b.columns, coalesce(m.fields->>'reference', 'reference'))] AS reference) r
  WHERE cardinality(l.v) = cardinality(b.columns) AND l.v[array_position(b.columns, coalesce(m.fields->>'organization', 'organization'))] = s.organization_code
    AND l.v[array_position(b.columns, coalesce(m.fields->>'classification', 'classification'))] <> 'internal' AND r.reference ~ '^[A-Z0-9][A-Z0-9-]{0,39}$'
  ORDER BY b.tenant_id, r.reference, b.loaded_at, b.id, l.number;
-- Cases that were loaded after migration 029 and before this one.
UPDATE service_case c SET classification = 'restricted' FROM case_restriction r WHERE c.classification = 'internal' AND c.tenant_id = r.tenant_id AND c.reference = r.reference;
