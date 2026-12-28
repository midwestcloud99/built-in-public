// How other modules read imported cases and their totals. Use this instead of querying the tables. It works for the API and the worker.
import type { Tx } from '../../packages/persistence/index.ts';
import type { CaseT, ReconciliationT } from './contract.ts';

const CASE = `SELECT s.id, s.reference, s.opened_at AS "openedAt", s.first_assigned_at AS "firstAssignedAt", s.reassignments, s.triage_minutes AS "triageMinutes",
      s.classification, CASE WHEN s.classification = 'internal' THEN s.summary END AS summary,
      json_build_object('importId', b.id, 'fileName', b.file_name, 'fileHash', b.file_hash, 'row', r.row_number, 'mappingVersion', coalesce(m.version, 1)) AS source
    FROM service_case s JOIN import_row r ON r.case_id = s.id AND r.outcome = 'accepted' JOIN import_batch b ON b.id = r.batch_id LEFT JOIN data_mapping m ON m.id = b.mapping_id`;
const view = (r: any) => ({ ...r, openedAt: r.openedAt.toISOString(), firstAssignedAt: r.firstAssignedAt.toISOString() });

/** Newest first, or only those without a queue on record. The transaction limits it to one organization; the caller still checks permission. */
export async function readCases(tx: Tx, { before = null, limit = 100, unsorted = false }: { before?: string | null; limit?: number; unsorted?: boolean } = {}): Promise<CaseT[]> {
  const { rows } = await tx.query(`${CASE}
    WHERE ($1::uuid IS NULL OR (s.opened_at, s.id) < (SELECT opened_at, id FROM service_case WHERE id = $1)) AND (NOT $3 OR s.category = 'unsorted')
    ORDER BY s.opened_at DESC, s.id DESC LIMIT $2`, [before, limit, unsorted]);
  return rows.map(view);
}
/** One imported case, with the queue on record: `unsorted` until someone's approved triage. Null if it does not exist here or did not come from a file. The caller still checks permission. */
export async function readCase(tx: Tx, id: string): Promise<(CaseT & { queue: string }) | null> {
  const { rows: [found] } = await tx.query(`${CASE} WHERE s.id = $1`, [id]);
  return found ? { ...view(found), queue: (await tx.query('SELECT category FROM service_case WHERE id = $1', [id])).rows[0].category } : null;
}

/** Totals from the saved records, and whether they add up. Only cases from files have an opening time: the foundation's own cases do not count, also when a file restricted one. One statement, so an import saved meanwhile cannot appear in only some of them. */
export async function readReconciliation(tx: Tx): Promise<ReconciliationT> {
  return (await tx.query(`
  WITH files AS (SELECT b.status, b.file_rows, (SELECT count(*) FROM import_row r WHERE r.batch_id = b.id) AS recorded FROM import_batch b),
    outcomes AS (SELECT count(*) FILTER (WHERE outcome = 'accepted')::int AS accepted, count(*) FILTER (WHERE outcome = 'duplicate')::int AS duplicates, count(*) FILTER (WHERE outcome = 'quarantined')::int AS quarantined FROM import_row),
    cases AS (SELECT count(*)::int AS total, count(*) FILTER (WHERE classification = 'internal')::int AS internal, count(*) FILTER (WHERE classification = 'restricted')::int AS restricted,
      count(*) FILTER (WHERE reassignments > 0)::int AS reassigned, coalesce(sum(reassignments), 0)::int AS reassignments, coalesce(sum(triage_minutes), 0)::int AS "triageMinutes",
      (percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_assigned_at - opened_at) / 60))::float8 AS "medianMinutesToFirstAssignment" FROM service_case WHERE opened_at IS NOT NULL)
  SELECT NOT EXISTS (SELECT 1 FROM files WHERE recorded <> CASE status WHEN 'loaded' THEN file_rows ELSE 0 END) AND outcomes.accepted = cases.total AS balanced,
    (SELECT json_build_object('loaded', count(*) FILTER (WHERE status = 'loaded'), 'held', count(*) FILTER (WHERE status = 'held')) FROM files) AS files,
    json_build_object('inLoadedFiles', (SELECT coalesce(sum(file_rows), 0) FROM files WHERE status = 'loaded'), 'accepted', accepted, 'duplicates', duplicates, 'quarantined', quarantined) AS rows,
    (SELECT coalesce(json_object_agg(reason, n), '{}') FROM (SELECT reason, count(*) AS n FROM import_row WHERE reason IS NOT NULL GROUP BY reason ORDER BY reason) x) AS reasons,
    to_json(cases) AS cases FROM outcomes, cases`)).rows[0];
}
