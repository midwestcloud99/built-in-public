// Data Platform: CSV imports, quarantine, column mappings, lineage and reconciliation. Row rules are in rules.ts.
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { PageQuery } from '../../packages/contracts/index.ts';
import { ApiError, authorize, body, judge, notFound, ok, recorded, refuse, tell, type Ctx, type ModuleRoute, type PlatformModule } from '../../packages/module-kit/index.ts';
import { sha256 } from '../../packages/security/credentials.ts';
import { readCases, readReconciliation } from './cases.ts';
import { SPECS, type ApproveBody, type ImportBody, type MappingBody } from './contract.ts';
import { CsvError, parseCsv } from './csv.ts';
import { FIELDS, MIN_KNOWN_COLUMNS, STANDARD, type Mapping } from './fields.ts';
import { partyRoutes } from './parties.ts';
import { judgeRows, restrictedReferences, unevenReference, type Outcome, type Saved } from './rules.ts';

const PAGE = 100, MAX_ROWS = 1000, MAX_COLUMNS = 40, MAX_WAITING = 20;
const layoutOf = (columns: string[]) => sha256(JSON.stringify([...columns].sort()));
const STANDARD_LAYOUT = layoutOf([...FIELDS]);
/** One import, proposal or approval at a time in an organization, so each sees everything the one before it saved. */
const takeTurn = (c: Ctx) => c.tx.query("SELECT pg_advisory_xact_lock(hashtextextended('data:' || $1, 7403))", [c.who.tenantId]);

const IMPORT = `SELECT b.id, b.file_name AS "fileName", b.file_hash AS "fileHash", b.status, b.file_rows AS rows, n.accepted, n.duplicates, n.quarantined, b.columns,
  CASE WHEN b.status = 'held' THEN (SELECT json_agg(json_build_object('id', w.id, 'fileName', w.file_name) ORDER BY w.created_at, w.id) FROM import_batch w WHERE w.layout = b.layout AND w.status = 'held') ELSE '[]' END AS waiting,
  u.name AS "importedBy", b.created_at AS "createdAt", b.loaded_at AS "loadedAt", CASE WHEN b.status = 'loaded' THEN coalesce(m.version, 1) END AS "mappingVersion",
  CASE WHEN m.id IS NOT NULL THEN json_build_object('id', m.id, 'version', m.version, 'status', m.status, 'fields', m.fields, 'proposedBy', p.name, 'proposedById', m.proposed_by, 'approvedBy', a.name) END AS mapping
  FROM import_batch b JOIN app_user u ON u.id = b.imported_by
  LEFT JOIN data_mapping m ON m.id = b.mapping_id OR (b.status = 'held' AND m.layout = b.layout AND m.status = 'proposed')
  LEFT JOIN app_user p ON p.id = m.proposed_by LEFT JOIN app_user a ON a.id = m.approved_by
  CROSS JOIN LATERAL (SELECT count(*) FILTER (WHERE outcome = 'accepted')::int AS accepted, count(*) FILTER (WHERE outcome = 'duplicate')::int AS duplicates,
    count(*) FILTER (WHERE outcome = 'quarantined')::int AS quarantined FROM import_row r WHERE r.batch_id = b.id) n`;
type Row = { columns: string[]; mapping: { fields: Mapping } | null };
const view = (r: Row) => ({
  ...r, missingColumns: FIELDS.filter(f => !r.columns.includes(f)), unknownColumns: r.columns.filter(x => !(FIELDS as readonly string[]).includes(x)),
  mapping: r.mapping && { ...r.mapping, ignored: r.columns.filter(x => !Object.values(r.mapping!.fields).includes(x)) },
});
const readImport = async (c: Ctx, id: string) => (await c.tx.query(`${IMPORT} WHERE b.id = $1`, [id])).rows.map(view)[0];

/** The header and the rows, or a refusal of the whole file. Nothing in a file that cannot be read reliably is saved. */
function readFile(csv: string) {
  const refused = (message: string) => new ApiError(422, 'invalid', 'invalid_csv', message);
  try {
    const [header, ...rows] = parseCsv(csv), columns = header?.fields ?? [];
    if (!columns.length || !rows.length) throw refused('The file needs a header and at least one row.');
    // Before anything that saves or shows the first row: without a header it is someone's data. The message must not repeat it.
    if (columns.length < FIELDS.length || FIELDS.filter(f => columns.includes(f)).length < MIN_KNOWN_COLUMNS)
      throw refused(`The first row must be a header with at least ${FIELDS.length} columns, separated by commas, and at least ${MIN_KNOWN_COLUMNS} of the expected names: ${FIELDS.join(', ')}.`);
    if (columns.length > MAX_COLUMNS || columns.some(x => !x.trim() || x.length > 100)) throw refused(`The header needs 1 to ${MAX_COLUMNS} named columns of at most 100 characters.`);
    if (new Set(columns).size !== columns.length) throw refused('Two columns have the same name.');
    if (rows.length > MAX_ROWS) throw refused(`A file can have at most ${MAX_ROWS} rows.`);
    return { columns, rows };
  } catch (e) { throw e instanceof CsvError ? refused(e.message) : e; }
}

/** Loads one held or new file with an approved mapping. A null `mappingId` means the standard format. */
async function load(c: Ctx, batchId: string, mappingId: string | null, mapping: Mapping, policyVersion: number | null) {
  const { rows: [batch] } = await c.tx.query('SELECT content, file_hash AS "fileHash" FROM import_batch WHERE id = $1', [batchId]);
  const { rows: [source] } = await c.tx.query('SELECT organization_code AS code FROM data_source');
  if (!source) throw new ApiError(409, 'conflict', 'source_not_set_up', 'This organization has no source set up, so its rows cannot be checked.');
  const { columns, rows } = readFile(batch.content), at = columns.indexOf(mapping.reference);
  const time = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS ${column}`;
  const known = await c.tx.query(`SELECT id, reference, ${time('opened_at')}, ${time('first_assigned_at')}, reassignments::text, triage_minutes::text, classification, summary
    FROM service_case WHERE reference = ANY($1)`, [rows.map(r => r.fields[at] ?? '')]);
  const saved = new Map<string, Saved>(known.rows.map(({ id, ...values }) => [values.reference, { id, values }]));
  // A comma without quotes shifts what follows it. Such a row counts as not calling its case internal, whatever its label seems to be, if the case is clear.
  const about = unevenReference(columns, mapping, source.code), uneven = new Map(rows.filter(r => r.fields.length !== columns.length).map(r => [r.row, about(r.fields)]));
  const outcomes = judgeRows(rows, columns, mapping, source.code, saved, uneven);
  const first = restrictedReferences(rows, columns, mapping, source.code);
  for (const [row, reference] of uneven) if (reference && row < (first.get(reference) ?? Infinity)) first.set(reference, row);
  // What any row ever called restricted stays so, also when that row came before its case. takeTurn() makes imports follow one another, so none misses what the one before it said.
  await c.tx.query(`INSERT INTO case_restriction (tenant_id, reference, batch_id, row_number) SELECT $1, reference, $2, "row" FROM jsonb_to_recordset($3) AS r(reference text, "row" int) ON CONFLICT DO NOTHING`,
    [c.who.tenantId, batchId, JSON.stringify([...first].map(([reference, row]) => ({ reference, row })))]);
  const said = new Map((await c.tx.query(`SELECT r.reference, r.row_number AS row, r.batch_id AS "batchId", b.file_name AS file FROM case_restriction r JOIN import_batch b ON b.id = r.batch_id WHERE r.reference = ANY($1)`,
    [[...first.keys(), ...rows.map(r => r.fields[at] ?? '')]])).rows.map(r => [r.reference as string, r]));
  /** Why the text of a case is hidden although this row, which was not refused, calls it internal. */
  const because = (o: Outcome) => {
    const r = o.outcome !== 'quarantined' && said.get(o.reference!);
    return r && rows.find(x => x.row === o.row)!.fields[columns.indexOf(mapping.classification)] === 'internal' ? { detail: `The text is hidden, because row ${r.row} of ${r.batchId === batchId ? 'this file' : `"${r.file}"`} does not call the case internal` } : {};
  };

  // The export does not say which team a case belongs to. Sorting is a later module's work.
  await c.tx.query(`INSERT INTO service_case (id, tenant_id, reference, category, summary, opened_at, first_assigned_at, reassignments, triage_minutes, classification)
    SELECT id, $1, reference, 'unsorted', summary, opened_at, first_assigned_at, reassignments, triage_minutes, classification
    FROM jsonb_to_recordset($2) AS r(id uuid, reference text, summary text, opened_at timestamptz, first_assigned_at timestamptz, reassignments int, triage_minutes int, classification text)`,
  [c.who.tenantId, JSON.stringify(outcomes.flatMap(o => o.outcome === 'accepted' ? [{ id: o.caseId, ...o.values }] : []))]);
  await c.tx.query(`INSERT INTO import_row (tenant_id, batch_id, row_number, outcome, reference, reason, detail, case_id)
    SELECT $1, $2, "row", outcome, reference, reason, detail, "caseId" FROM jsonb_to_recordset($3) AS r("row" int, outcome text, reference text, reason text, detail text, "caseId" uuid)`,
  [c.who.tenantId, batchId, JSON.stringify(outcomes.map(o => ({ ...o, ...because(o) })))]);
  const hidden = (await c.tx.query('SELECT restrict_cases($1) AS id', [[...said.keys()]])).rows.map(r => r.id);
  if (hidden.length) await tell(c, 'case.restricted', { importId: batchId, caseIds: hidden, policyVersion });
  await c.tx.query("UPDATE import_batch SET status = 'loaded', mapping_id = $2, loaded_at = now() WHERE id = $1", [batchId, mappingId]);
  const loaded = (await readImport(c, batchId)) as unknown as Record<string, unknown>;
  const { accepted, duplicates, quarantined, mappingVersion } = loaded;
  await tell(c, 'source.ingested', { importId: batchId, fileHash: batch.fileHash, mappingVersion, accepted, duplicates, quarantined, policyVersion });
  return loaded;
}

const routes: ModuleRoute[] = [
  { spec: SPECS.imports, action: 'data.read', handler: async c => {
    const { before } = c.req.query as z.infer<typeof PageQuery>;
    const { rows } = await c.tx.query(`${IMPORT} WHERE $1::uuid IS NULL OR (b.created_at, b.id) < (SELECT created_at, id FROM import_batch WHERE id = $1)
      ORDER BY b.created_at DESC, b.id DESC LIMIT ${PAGE + 1}`, [before ?? null]);
    return ok({ items: rows.slice(0, PAGE).map(view), nextCursor: rows.length > PAGE ? rows[PAGE - 1].id : null });
  } },
  { spec: SPECS.detail, action: 'data.read', handler: async c => {
    const found = await readImport(c, c.id);
    if (!found) return notFound(c, 'data.read', c.id);
    const { rows } = await c.tx.query('SELECT row_number AS row, outcome, reference, reason, detail, case_id AS "caseId" FROM import_row WHERE batch_id = $1 ORDER BY row_number', [c.id]);
    return ok({ ...found, outcomes: rows });
  } },
  { spec: SPECS.import, action: 'data.import', handler: async c => {
    const { fileName, csv } = body<typeof ImportBody>(c), id = randomUUID(), { columns, rows } = readFile(csv), layout = layoutOf(columns);
    const verdict = await authorize(c, 'data.import', id);
    if (!verdict.allow) return refuse(c, 403, 'forbidden', verdict.reasonCode);
    await takeTurn(c);
    const { rows: [approved] } = await c.tx.query("SELECT id, fields FROM data_mapping WHERE layout = $1 AND status = 'approved'", [layout]);
    const mapping: Mapping | undefined = layout === STANDARD_LAYOUT ? STANDARD : approved?.fields;
    if (!mapping) {
      // Approval loads every waiting file in one transaction, so their number is limited.
      const { rows: [{ n }] } = await c.tx.query("SELECT count(*)::int AS n FROM import_batch WHERE layout = $1 AND status = 'held'", [layout]);
      if (n >= MAX_WAITING) throw new ApiError(409, 'conflict', 'too_many_held', `${MAX_WAITING} files with these columns are already waiting. Have a mapping approved first.`);
    }
    await c.tx.query("INSERT INTO import_batch (id, tenant_id, file_name, content, file_hash, columns, layout, file_rows, status, imported_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'held',$9)",
      [id, c.who.tenantId, fileName, csv, sha256(csv), columns, layout, rows.length, c.who.userId]);
    if (mapping) return ok(await load(c, id, layout === STANDARD_LAYOUT ? null : approved.id, mapping, verdict.policyVersion), 201);
    await tell(c, 'source.held', { importId: id, fileHash: sha256(csv), policyVersion: verdict.policyVersion });
    return ok(await readImport(c, id), 201);
  } },
  { spec: SPECS.propose, action: 'mapping.propose', handler: async c => {
    const { fields } = body<typeof MappingBody>(c), id = randomUUID();
    await takeTurn(c);
    const { rows: [batch] } = await c.tx.query('SELECT status, columns, layout FROM import_batch WHERE id = $1', [c.id]);
    if (!batch) return notFound(c, 'mapping.propose', c.id);
    if (batch.status !== 'held') throw new ApiError(409, 'conflict', 'import_not_held', 'This file has already been loaded.');
    const used = Object.values(fields);
    if (new Set(used).size !== used.length || used.some(x => !batch.columns.includes(x))) throw new ApiError(422, 'invalid', 'invalid_mapping', 'Choose a different column of this file for each field.');
    const verdict = await authorize(c, 'mapping.propose', id);
    if (!verdict.allow) return refuse(c, 403, 'forbidden', verdict.reasonCode);
    await c.tx.query("UPDATE data_mapping SET status = 'replaced' WHERE layout = $1 AND status = 'proposed'", [batch.layout]);
    const { rows: [{ version }] } = await c.tx.query('INSERT INTO data_mapping (id, tenant_id, version, layout, fields, proposed_by) SELECT $1, $2, coalesce(max(version), 1) + 1, $3, $4, $5 FROM data_mapping RETURNING version',
      [id, c.who.tenantId, batch.layout, fields, c.who.userId]);
    await tell(c, 'mapping.proposed', { mappingId: id, mappingVersion: version, importId: c.id, policyVersion: verdict.policyVersion });
    return ok(await readImport(c, c.id), 201);
  } },
  { spec: SPECS.approve, action: 'mapping.approve', handler: async c => {
    await takeTurn(c);
    const { rows: [mapping] } = await c.tx.query('SELECT version, layout, fields, status, proposed_by AS "proposerId" FROM data_mapping WHERE id = $1', [c.id]);
    if (!mapping) return notFound(c, 'mapping.approve', c.id);
    const waiting = (await c.tx.query("SELECT id FROM import_batch WHERE layout = $1 AND status = 'held' ORDER BY created_at, id", [mapping.layout])).rows.map(r => r.id as string);
    const shown = new Set(body<typeof ApproveBody>(c).importIds), verdict = await judge(c, 'mapping.approve', { id: c.id, proposerId: mapping.proposerId, status: mapping.status });
    const conflict = verdict.reasonCode === 'not_awaiting_decision' ? (mapping.status === 'replaced' ? 'mapping_replaced' : verdict.reasonCode)
      : verdict.allow && (shown.size !== waiting.length || waiting.some(w => !shown.has(w))) ? 'files_changed' : null;
    await recorded(c, 'mapping.approve', c.id, conflict ? { ...verdict, allow: false, reasonCode: conflict } : verdict);
    if (conflict) return refuse(c, 409, 'conflict', conflict);
    if (!verdict.allow) return refuse(c, 403, 'forbidden', verdict.reasonCode);
    await c.tx.query("UPDATE data_mapping SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1", [c.id, c.who.userId]);
    await tell(c, 'mapping.approved', { mappingId: c.id, mappingVersion: mapping.version, policyVersion: verdict.policyVersion });
    const imports = [];
    for (const id of waiting) imports.push(await load(c, id, c.id, mapping.fields, verdict.policyVersion));
    return ok({ imports });
  } },
  { spec: SPECS.cases, action: 'data.read', handler: async c => {
    const { before } = c.req.query as z.infer<typeof PageQuery>, found = await readCases(c.tx, { before, limit: PAGE + 1 });
    return ok({ items: found.slice(0, PAGE), nextCursor: found.length > PAGE ? found[PAGE - 1]!.id : null });
  } },
  { spec: SPECS.reconciliation, action: 'data.read', handler: async c => ok(await readReconciliation(c.tx)) },
  ...partyRoutes,
];
export const data: PlatformModule = { name: 'data', routes };
