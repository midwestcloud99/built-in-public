-- Engineering: a list of evidence with a NULL in it is refused.
-- "Not equal to any of these" is neither true nor false when one of them is NULL, so a list with a NULL in it counted as all the evidence.
-- Now each piece of evidence must be found in the list, and a list with a NULL is refused.
ALTER POLICY decided_once ON release WITH CHECK (status <> 'approved' OR (array_position(seen_evidence, NULL) IS NULL
  AND NOT EXISTS (SELECT 1 FROM release_evidence e WHERE e.tenant_id = release.tenant_id AND e.release_id = release.id AND e.reported_by = release.decided_by)
  AND NOT EXISTS (SELECT 1 FROM release_evidence e WHERE e.tenant_id = release.tenant_id AND e.release_id = release.id AND (e.id = ANY (release.seen_evidence)) IS NOT TRUE)));
