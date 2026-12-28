-- Rows with too many or too few values, and cases that have no label.

-- Whose case is a row about, when it has too many or too few values? Too many usually means a comma in a text without quotes. The row is read in every way in which one place explains
-- the difference: one column whose value was split, or neighbouring columns that are missing. The readings with the fewest values that cannot belong in their column count.
-- If those all name this organization and the same valid reference, that is the answer. Otherwise it is null: nobody guesses. `p_fields` says which column fills which field.
CREATE FUNCTION uneven_row_reference(p_cells text[], p_columns text[], p_fields jsonb, p_organization text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  WITH size AS (SELECT cardinality(p_columns) AS n, cardinality(p_cells) - cardinality(p_columns) AS extra),
  col AS (SELECT c.n, f.key AS field FROM unnest(p_columns) WITH ORDINALITY c(name, n) LEFT JOIN jsonb_each_text(p_fields) f ON f.value = c.name),
  -- `at` is the column that was split, or the first of those that are missing.
  reading AS (SELECT at, extra FROM size, generate_series(1, CASE WHEN extra > 0 THEN n ELSE n + extra + 1 END) at WHERE extra <> 0),
  cell AS (SELECT r.at, col.field, r.extra > 0 AND col.n = r.at AS split,
      CASE WHEN col.n < r.at THEN p_cells[col.n] WHEN col.n >= r.at + greatest(-r.extra, 1) THEN p_cells[col.n + r.extra] END AS v FROM reading r, col),
  judged AS (SELECT at, max(v) FILTER (WHERE field = 'reference') AS reference, max(v) FILTER (WHERE field = 'organization') AS organization,
      count(*) FILTER (WHERE CASE WHEN split THEN field <> 'summary' WHEN v IS NULL THEN false ELSE CASE field
        WHEN 'reference' THEN v !~ '^[A-Z0-9][A-Z0-9-]{0,39}$' WHEN 'organization' THEN v !~ '^[a-z0-9-]{1,40}$'
        WHEN 'opened_at' THEN v !~ '^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\dZ$' WHEN 'first_assigned_at' THEN v !~ '^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\dZ$'
        WHEN 'reassignments' THEN v !~ '^(0|[1-9]\d{0,3})$' WHEN 'triage_minutes' THEN v !~ '^(0|[1-9]\d{0,3})$' WHEN 'classification' THEN v NOT IN ('internal', 'restricted')
        ELSE v = p_organization END END) AS faults FROM cell GROUP BY at), -- A text that is exactly the organization's name is more likely its name.
  best AS (SELECT * FROM judged WHERE faults = (SELECT min(faults) FROM judged))
  SELECT min(reference) FROM best HAVING count(DISTINCT reference) = 1 AND bool_and(coalesce(reference, '') ~ '^[A-Z0-9][A-Z0-9-]{0,39}$' AND coalesce(organization, '') = p_organization)
$$;
REVOKE ALL ON FUNCTION uneven_row_reference(text[], text[], jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION uneven_row_reference(text[], text[], jsonb, text) TO platform_api;

-- The foundation's own cases have no label. A row that calls one restricted hides it as well.
CREATE OR REPLACE FUNCTION restrict_cases(p_references text[]) RETURNS SETOF uuid LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE service_case SET classification = 'restricted' WHERE tenant_id = current_tenant() AND reference = ANY(p_references) AND classification IS DISTINCT FROM 'restricted' RETURNING id
$$;

-- The rows loaded until now, from the kept files, read as migration 032 did. The header is row 1.
CREATE TEMP TABLE uneven_row AS
WITH value AS (
  SELECT b.id, f.n, f.m[2] <> ',' AS ends, CASE WHEN f.m[1] LIKE '"%' THEN replace(substr(f.m[1], 2, length(f.m[1]) - 2), '""', '"') ELSE f.m[1] END AS v
  FROM import_batch b, regexp_matches(b.content || E'\n', '("(?:[^"]|"")*"|[^",\r\n]*)(,|\r\n|\r|\n)', 'g') WITH ORDINALITY AS f(m, n)
  WHERE b.status = 'loaded' AND EXISTS (SELECT 1 FROM import_row r WHERE r.tenant_id = b.tenant_id AND r.batch_id = b.id AND r.reason = 'wrong_column_count')),
numbered AS (SELECT id, n, v, count(*) FILTER (WHERE ends) OVER (PARTITION BY id ORDER BY n ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS line FROM value),
line AS (SELECT id, line + 1 AS number, array_agg(v ORDER BY n) AS v FROM numbered GROUP BY id, line)
SELECT b.tenant_id, b.id AS batch_id, b.loaded_at, r.row_number, uneven_row_reference(l.v, b.columns, coalesce(m.fields, '{"reference":"reference","organization":"organization","opened_at":"opened_at",
    "first_assigned_at":"first_assigned_at","reassignments":"reassignments","triage_minutes":"triage_minutes","classification":"classification","summary":"summary"}'), s.organization_code) AS reference
  FROM line l JOIN import_batch b USING (id) JOIN import_row r ON r.tenant_id = b.tenant_id AND r.batch_id = b.id AND r.row_number = l.number AND r.reason = 'wrong_column_count'
    JOIN data_source s ON s.tenant_id = b.tenant_id LEFT JOIN data_mapping m ON m.id = b.mapping_id;
INSERT INTO case_restriction (tenant_id, reference, batch_id, row_number)
  SELECT DISTINCT ON (tenant_id, reference) tenant_id, reference, batch_id, row_number FROM uneven_row WHERE reference IS NOT NULL ORDER BY tenant_id, reference, loaded_at, batch_id, row_number ON CONFLICT DO NOTHING;
-- The same words as in modules/data/rules.ts.
UPDATE import_row r SET reason = CASE WHEN u.reference IS NULL THEN 'unclear_row' ELSE r.reason END,
    detail = r.detail || CASE WHEN u.reference IS NULL THEN '. No case of this organization can be read from it for certain, so it hides nothing' ELSE '. The text of its case is hidden' END
  FROM uneven_row u WHERE r.tenant_id = u.tenant_id AND r.batch_id = u.batch_id AND r.row_number = u.row_number;
DROP TABLE uneven_row;
UPDATE service_case c SET classification = 'restricted' FROM case_restriction r WHERE c.classification IS DISTINCT FROM 'restricted' AND c.tenant_id = r.tenant_id AND c.reference = r.reference;
