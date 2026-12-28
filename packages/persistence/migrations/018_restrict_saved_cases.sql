-- Migration 012 hides a case when a row calls it restricted, but only for rows that arrive later. This does the same for rows already on record.
-- There are two valid labels, so for a case that is still internal, a row that differs in classification said restricted. A label that was not valid counts as restricted too.
UPDATE service_case c SET classification = 'restricted' WHERE c.classification = 'internal' AND EXISTS (
  SELECT 1 FROM import_row r WHERE r.tenant_id = c.tenant_id AND r.reference = c.reference AND r.outcome = 'quarantined'
    AND ((r.reason IN ('changed_existing_case','conflicting_duplicate') AND r.detail ~ '\mclassification\M') OR (r.reason = 'invalid_value' AND r.detail LIKE 'classification is%')));
-- A file that was held without a header has someone's data where its column names should be. It can never be loaded, so the names are replaced.
UPDATE import_batch b SET columns = ARRAY(SELECT 'hidden column ' || n FROM generate_series(1, cardinality(b.columns)) n) WHERE b.status = 'held'
  AND (cardinality(b.columns) < 8 OR (SELECT count(*) FROM unnest(b.columns) x WHERE x IN ('reference','organization','opened_at','first_assigned_at','reassignments','triage_minutes','classification','summary')) < 4);
