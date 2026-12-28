-- The search over readings of migration 033 was too slow. The rule is now `unevenReference` in modules/data/rules.ts, one look per row.
-- This reads the uneven rows of the files loaded until now by the same rule and names the hidden cases. What the old rule hid stays hidden, also where the new one would call the row unclear.
CREATE TEMP TABLE layout AS -- Where each field is, and the first and last column of free text: the summary, and every column that fills no field.
SELECT b.tenant_id, b.id AS batch_id, b.content, b.columns, b.loaded_at, s.organization_code AS organization, m.fields, cardinality(b.columns) AS size, p.*, x.first_text, x.last_text
  FROM import_batch b JOIN data_source s ON s.tenant_id = b.tenant_id LEFT JOIN data_mapping d ON d.id = b.mapping_id
  CROSS JOIN LATERAL (SELECT coalesce(d.fields, '{"reference":"reference","organization":"organization","opened_at":"opened_at","first_assigned_at":"first_assigned_at",
    "reassignments":"reassignments","triage_minutes":"triage_minutes","classification":"classification","summary":"summary"}') AS fields) m
  CROSS JOIN LATERAL (SELECT array_position(b.columns, m.fields->>'reference') AS reference_at, array_position(b.columns, m.fields->>'organization') AS organization_at) p
  CROSS JOIN LATERAL (SELECT min(c.n)::int AS first_text, max(c.n)::int AS last_text FROM unnest(b.columns) WITH ORDINALITY c(name, n)
    WHERE NOT EXISTS (SELECT 1 FROM jsonb_each_text(m.fields) f WHERE f.value = c.name AND f.key <> 'summary')) x
  WHERE b.status = 'loaded' AND EXISTS (SELECT 1 FROM import_row r WHERE r.tenant_id = b.tenant_id AND r.batch_id = b.id AND r.reason IN ('wrong_column_count', 'unclear_row'));

CREATE TEMP TABLE uneven_row AS -- The files read as migration 032 did. The header is row 1.
WITH value AS (
  SELECT l.batch_id, f.n, f.m[2] <> ',' AS ends, CASE WHEN f.m[1] LIKE '"%' THEN replace(substr(f.m[1], 2, length(f.m[1]) - 2), '""', '"') ELSE f.m[1] END AS v
  FROM layout l, regexp_matches(l.content || E'\n', '("(?:[^"]|"")*"|[^",\r\n]*)(,|\r\n|\r|\n)', 'g') WITH ORDINALITY AS f(m, n)),
numbered AS (SELECT batch_id, n, v, count(*) FILTER (WHERE ends) OVER (PARTITION BY batch_id ORDER BY n ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS line FROM value),
line AS (SELECT batch_id, line + 1 AS number, array_agg(v ORDER BY n) AS v FROM numbered GROUP BY batch_id, line),
-- Counted from the left if both columns come before all free text, from the right if both come after it. Otherwise `shift` is null.
uneven AS (SELECT l.*, r.row_number, r.reason, i.v, cardinality(i.v) AS values,
    CASE WHEN greatest(l.reference_at, l.organization_at) < l.first_text THEN 0
         WHEN least(l.reference_at, l.organization_at) > l.last_text AND cardinality(i.v) > l.size THEN cardinality(i.v) - l.size END AS shift
  FROM line i JOIN layout l USING (batch_id) JOIN import_row r ON r.tenant_id = l.tenant_id AND r.batch_id = l.batch_id AND r.row_number = i.number AND r.reason IN ('wrong_column_count', 'unclear_row'))
SELECT u.tenant_id, u.batch_id, u.loaded_at, u.row_number, u.values, u.size,
    CASE WHEN u.reason = 'wrong_column_count' THEN uneven_row_reference(u.v, u.columns, u.fields, u.organization) END AS hidden_before,
    CASE WHEN u.shift IS NOT NULL AND u.values >= u.first_text - 1 + u.size - u.last_text AND NOT EXISTS (
      -- Every field before the first text, counted from the left, and after the last one, counted from the right, has to look right.
      SELECT 1 FROM jsonb_each_text(u.fields) f CROSS JOIN LATERAL (SELECT array_position(u.columns, f.value) AS n) c
        CROSS JOIN LATERAL (SELECT u.v[CASE WHEN c.n < u.first_text THEN c.n ELSE c.n + u.values - u.size END] AS cell) x
      WHERE (c.n < u.first_text OR c.n > u.last_text) AND NOT coalesce(CASE f.key WHEN 'reference' THEN x.cell ~ '^[A-Z0-9][A-Z0-9-]{0,39}$' WHEN 'organization' THEN x.cell = u.organization
        WHEN 'opened_at' THEN x.cell ~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$' WHEN 'first_assigned_at' THEN x.cell ~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'
        WHEN 'reassignments' THEN x.cell ~ '^(0|[1-9][0-9]{0,3})$' WHEN 'triage_minutes' THEN x.cell ~ '^(0|[1-9][0-9]{0,3})$' WHEN 'classification' THEN x.cell IN ('internal', 'restricted') END, false))
      THEN u.v[u.reference_at + u.shift] END AS reference
  FROM uneven u;
INSERT INTO case_restriction (tenant_id, reference, batch_id, row_number)
  SELECT DISTINCT ON (tenant_id, reference) tenant_id, reference, batch_id, row_number FROM uneven_row WHERE reference IS NOT NULL ORDER BY tenant_id, reference, loaded_at, batch_id, row_number ON CONFLICT DO NOTHING;
-- The same words as in modules/data/rules.ts. What only the old rule read is named only if a case has that reference: it guessed, and could take a word of a text for one.
UPDATE uneven_row u SET hidden_before = 'its case' WHERE hidden_before IS DISTINCT FROM reference AND hidden_before IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM service_case c WHERE c.tenant_id = u.tenant_id AND c.reference = u.hidden_before);
UPDATE import_row r SET reason = 'wrong_column_count', reference = coalesce(nullif(u.hidden_before, 'its case'), u.reference),
    detail = u.values || ' values for ' || u.size || ' columns. The text of ' || concat_ws(' and ', u.hidden_before, nullif(u.reference, u.hidden_before)) || ' is hidden'
  FROM uneven_row u WHERE coalesce(u.hidden_before, u.reference) IS NOT NULL AND r.tenant_id = u.tenant_id AND r.batch_id = u.batch_id AND r.row_number = u.row_number;
UPDATE service_case c SET classification = 'restricted' FROM case_restriction r WHERE c.classification IS DISTINCT FROM 'restricted' AND c.tenant_id = r.tenant_id AND c.reference = r.reference;
DROP TABLE uneven_row, layout;
DROP FUNCTION uneven_row_reference(text[], text[], jsonb, text);
