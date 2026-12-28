-- An old version refused a row for its date and said nothing about its label, so neither 018 nor 022 saw that the row called its case restricted.
-- The kept files are read again as CSV, by the rule that new files follow (parseCsv in modules/data/csv.ts, restrictedReferences in rules.ts): a row with the right number of values, for this
-- organization, whose label is not exactly "internal", hides the case it names. Files that were loaded could be parsed, so their quoting is sound.
WITH value AS (
  SELECT b.id, f.n, f.m[2] <> ',' AS ends, CASE WHEN f.m[1] LIKE '"%' THEN replace(substr(f.m[1], 2, length(f.m[1]) - 2), '""', '"') ELSE f.m[1] END AS v
  FROM import_batch b, regexp_matches(b.content || E'\n', '("(?:[^"]|"")*"|[^",\r\n]*)(,|\r\n|\r|\n)', 'g') WITH ORDINALITY AS f(m, n) WHERE b.status = 'loaded'),
numbered AS (SELECT id, n, v, count(*) FILTER (WHERE ends) OVER (PARTITION BY id ORDER BY n ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS line FROM value),
line AS (SELECT id, array_agg(v ORDER BY n) AS v FROM numbered GROUP BY id, line),
named AS (
  SELECT DISTINCT b.tenant_id, l.v[array_position(b.columns, coalesce(m.fields->>'reference', 'reference'))] AS reference
  FROM line l JOIN import_batch b USING (id) JOIN data_source s ON s.tenant_id = b.tenant_id LEFT JOIN data_mapping m ON m.id = b.mapping_id
  WHERE cardinality(l.v) = cardinality(b.columns) AND l.v[array_position(b.columns, coalesce(m.fields->>'organization', 'organization'))] = s.organization_code
    AND l.v[array_position(b.columns, coalesce(m.fields->>'classification', 'classification'))] <> 'internal')
UPDATE service_case c SET classification = 'restricted' FROM named n WHERE c.classification = 'internal' AND c.tenant_id = n.tenant_id AND c.reference = n.reference;
