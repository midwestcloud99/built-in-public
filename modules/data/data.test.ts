// Through the real API on a private database. Expected totals come from docs/scenario, never from this module.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test, { after, before, beforeEach } from 'node:test';
import { HARBOR, NORTHLINE, POLICY } from '../../fixtures/seed.ts';
import type { Tx } from '../../packages/persistence/index.ts';
import { withTenant } from '../../packages/persistence/index.ts';
import { openTestApi } from '../../tests/support.ts';
import { readCases } from './cases.ts';
import type { CaseT, ImportDetailT, ImportT, ReconciliationT } from './contract.ts';
import { parseCsv } from './csv.ts';
import { FIELDS, MAX_REQUEST_BYTES, STANDARD } from './fields.ts';
import { restrictedReferences } from './rules.ts';

const fixture = (name: string) => readFileSync(new URL(`../../docs/scenario/fixtures/${name}`, import.meta.url), 'utf8');
const D = '/modules/data', INTAKE = fixture('intake-export.csv'), DRIFT = fixture('intake-export-drift.csv'), expected = JSON.parse(fixture('expected.json'));
const HEADER = FIELDS.join(','), row = (n: number, summary = 'Printer jams', more = {}) => Object.values({ ...STANDARD, reference: `T-${n}`, organization: 'northline', opened_at: '2026-12-01T08:00:00Z', first_assigned_at: '2026-12-01T08:30:00Z', reassignments: '1', triage_minutes: '5', classification: 'internal', summary, ...more }).join(',');
const file = (...rows: string[]) => [HEADER, ...rows].join('\n'), DRIFT_FIELDS = { ...STANDARD, summary: 'short_description' };
const id = (role: string, org = NORTHLINE) => org.users.find(u => u.role === role)!.id;
let t: Awaited<ReturnType<typeof openTestApi>>, cookies: Record<string, string>;
const send = (csv: string, by = 'operator', fileName = 'export.csv', key?: string) => t.call(cookies[by]!, 'POST', `${D}/imports`, { fileName, csv }, key);
const get = async <T>(path: string, by = 'operator') => { const r = await t.call(cookies[by]!, 'GET', `${D}${path}`); assert.equal(r.status, 200, r.reason); return r.body as T; };
const propose = (importId: string, fields: object = DRIFT_FIELDS, by = 'operator') => t.call(cookies[by]!, 'POST', `${D}/imports/${importId}/mapping`, { fields });
/** Without `importIds`, names every file waiting now, as the page does. */
const approve = async (mappingId: string, by = 'reviewer', importIds?: string[]) => t.call(cookies[by]!, 'POST', `${D}/mappings/${mappingId}/approve`, { importIds: importIds ?? await waitingFor(mappingId) });
async function waitingFor(mappingId: string) {
  const ids = (await t.owner.query("SELECT b.id FROM import_batch b JOIN data_mapping m ON m.layout=b.layout AND m.tenant_id=b.tenant_id WHERE m.id=$1 AND b.status='held'", [mappingId])).rows.map(r => r.id);
  return ids.length ? ids : [crypto.randomUUID()];
}
/** Every table that holds this text. */
async function where(text: string) {
  const tables = (await t.owner.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'")).rows.map(r => r.table_name as string), found: string[] = [];
  for (const n of tables) if ((await t.owner.query(`SELECT 1 FROM "${n}" x WHERE x::text LIKE '%' || $1 || '%' LIMIT 1`, [text])).rowCount) found.push(n);
  return found.sort();
}
const caseOf = async (reference: string) => { const c = (await allCases('sponsor')).find(x => x.reference === reference)!; return [c.classification, c.summary]; };
const counts = (i: ImportT) => [i.status, i.accepted, i.duplicates, i.quarantined];
const decisions = async (correlationId: unknown) => (await t.owner.query("SELECT action || ' ' || outcome || ' ' || reason_code AS d FROM policy_decision WHERE correlation_id=$1", [correlationId])).rows.map(r => r.d);
const saved = async () => (await t.owner.query('SELECT (SELECT count(*)::int FROM import_batch) AS files, (SELECT count(*)::int FROM service_case WHERE classification IS NOT NULL) AS cases, (SELECT count(*)::int FROM data_mapping) AS mappings')).rows[0];
async function allCases(by = 'operator') {
  const items: CaseT[] = []; let next: string | null = null;
  do { const page: { items: CaseT[]; nextCursor: string | null } = await get(`/cases${next ? `?before=${next}` : ''}`, by); items.push(...page.items); next = page.nextCursor; } while (next);
  return items;
}
/** Runs SQL as the API's own database role, inside one organization. */
async function asApi<T>(tenant: string, work: (tx: Tx) => Promise<T>) {
  const tx = await t.owner.connect();
  try { await tx.query('BEGIN'); await tx.query('SET LOCAL ROLE platform_api'); await tx.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]); return await work(tx); }
  finally { await tx.query('ROLLBACK'); tx.release(); }
}

before(async () => {
  t = await openTestApi();
  cookies = { '': '' };
  for (const role of ['admin', 'sponsor', 'reviewer', 'operator', 'auditor']) { cookies[role] = await t.as(role); cookies[`harbor-${role}`] = await t.as(role, HARBOR); }
});
after(() => t?.close());
beforeEach(async () => { await t.owner.query('TRUNCATE case_restriction, import_row, import_batch, data_mapping'); await t.owner.query('DELETE FROM service_case WHERE classification IS NOT NULL'); });

test('S01 and S02: the intake file loads as expected, and loading it again changes nothing', async () => {
  const first = await send(INTAKE), again = await send(INTAKE), { accepted, exactDuplicatesIgnored, quarantined, rawRows } = expected.intake;
  assert.equal(first.status, 201);
  const bad = Object.values<number>(quarantined).reduce((a, b) => a + b);
  assert.deepEqual([first.body.rows, ...counts(first.body)], [rawRows, 'loaded', accepted, exactDuplicatesIgnored, bad]);
  assert.deepEqual([again.body.rows, ...counts(again.body)], [rawRows, 'loaded', 0, accepted + exactDuplicatesIgnored, bad]);
  for (const i of [first, again]) {
    const { outcomes } = await get<ImportDetailT>(`/imports/${i.body.id}`), found: Record<string, number> = {};
    for (const o of outcomes) if (o.reason) found[o.reason] = (found[o.reason] ?? 0) + 1;
    assert.deepEqual(found, quarantined);
  }
  assert.equal((await saved()).cases, accepted);
});

test('S03: the changed file is held until someone else approves its mapping', async () => {
  const held = await send(DRIFT, 'operator', 'drift.csv'), { rows, acceptedBeforeMappingApproval, acceptedAfterMappingApproval, unknownColumns, missingColumns } = expected.drift;
  assert.deepEqual([held.body.rows, ...counts(held.body)], [rows, 'held', acceptedBeforeMappingApproval, 0, 0]);
  assert.deepEqual([held.body.missingColumns, [...held.body.unknownColumns].sort(), held.body.mappingVersion], [missingColumns, unknownColumns, null]);
  const proposed = await propose(held.body.id);
  assert.equal(proposed.status, 201); assert.deepEqual([proposed.body.mapping.version, proposed.body.mapping.ignored, proposed.body.accepted], [2, ['priority'], 0]);
  assert.equal((await saved()).cases, 0);
  const done = await approve(proposed.body.mapping.id);
  assert.equal(done.status, 200); assert.deepEqual(done.body.imports.map(counts), [['loaded', acceptedAfterMappingApproval, 0, 0]]);
  assert.deepEqual(await decisions(done.correlationId), ['mapping.approve allow permitted']);
  const cases = await allCases();
  assert.deepEqual([cases.length, new Set(cases.map(c => c.source.mappingVersion)).size, cases[0]!.source.mappingVersion, cases.find(c => c.reference === 'NL-204')!.summary], [5, 1, 2, 'Account locked after holiday']);
  assert.deepEqual(counts((await send(DRIFT)).body), ['loaded', 0, 5, 0], 'a later file with these columns uses the approved mapping');
  assert.equal((await approve(proposed.body.mapping.id)).status, 409);
  assert.equal((await propose(held.body.id)).reason, 'import_not_held');
});

test('nobody approves their own mapping, even after changing role', async () => {
  const mapping = (await propose((await send(DRIFT)).body.id)).body.mapping.id;
  await t.owner.query("UPDATE membership SET role='reviewer' WHERE user_id=$1", [id('operator')]);
  try {
    const own = await t.call(await t.as('operator'), 'POST', `${D}/mappings/${mapping}/approve`, { importIds: await waitingFor(mapping) });
    assert.deepEqual([own.status, own.reason, await decisions(own.correlationId)], [403, 'separation_of_duties', ['mapping.approve deny separation_of_duties']]);
    assert.equal((await saved()).cases, 0);
    await assert.rejects(asApi(NORTHLINE.id, tx => tx.query("UPDATE data_mapping SET status='approved', approved_by=proposed_by, approved_at=now()")), /check constraint/, 'the database refuses it too');
  } finally { await t.owner.query("UPDATE membership SET role='operator' WHERE user_id=$1", [id('operator')]); cookies.operator = await t.as('operator'); }
});

test('approval covers exactly the proposal that was read, and loads every file waiting for it', async () => {
  const a = (await send(DRIFT, 'operator', 'a.csv')).body, b = (await send(DRIFT.replaceAll('NL-20', 'NL-30'), 'operator', 'b.csv')).body, other = (await send(DRIFT.replaceAll('priority', 'urgency'))).body;
  const first = (await propose(a.id, { ...DRIFT_FIELDS, summary: 'priority' })).body.mapping, second = (await propose(b.id)).body.mapping;
  const stale = await approve(first.id);
  assert.deepEqual([stale.status, stale.reason], [409, 'mapping_replaced']); assert.deepEqual(await decisions(stale.correlationId), ['mapping.approve deny mapping_replaced']);
  assert.deepEqual((await approve(second.id)).body.imports.map((i: ImportT) => [i.id, i.accepted]), [[a.id, 5], [b.id, 5]]);
  assert.equal((await get<ImportDetailT>(`/imports/${other.id}`)).status, 'held', 'other columns need their own approval');
  for (const fields of [{ ...DRIFT_FIELDS, summary: 'missing' }, { ...DRIFT_FIELDS, summary: 'reference' }]) assert.deepEqual([(await propose(other.id, fields)).status, (await propose(other.id, fields)).reason], [422, 'invalid_mapping']);
  const { summary: _, ...incomplete } = DRIFT_FIELDS;
  for (const fields of [incomplete, { ...DRIFT_FIELDS, extra: 'priority' }]) assert.equal((await propose(other.id, fields)).reason, 'invalid_body');
});

test('every accepted or quarantined row traces to its file, row, hash and mapping', async () => {
  const batch = (await send(INTAKE, 'operator', 'intake.csv')).body as ImportT, lines = INTAKE.split('\n'), hash = createHash('sha256').update(INTAKE).digest('hex');
  assert.deepEqual([batch.fileHash, batch.mappingVersion], [hash, 1]);
  const cases = await allCases(), { outcomes } = await get<ImportDetailT>(`/imports/${batch.id}`);
  assert.deepEqual(outcomes.map(o => o.row), lines.slice(1, 111).map((_, i) => i + 2), 'no row is missing');
  for (const c of cases) {
    assert.deepEqual([c.source.importId, c.source.fileHash, c.source.fileName, c.source.mappingVersion], [batch.id, hash, 'intake.csv', 1]);
    assert.ok(lines[c.source.row - 1]!.startsWith(`${c.reference},`), c.reference);
  }
  for (const o of outcomes) if (o.outcome !== 'accepted') assert.ok(lines[o.row - 1]!.startsWith(o.reference === null ? '' : `${o.reference},`));
  await assert.rejects(t.owner.query("UPDATE import_batch SET content = content || ' '"), /check constraint/, 'the saved text always matches its hash');
});

test('a later file never changes a saved case', async () => {
  await send(file(row(1, 'First text'), row(2)));
  const later = await send(file(row(1, 'Second text'), row(2), row(3), row(1, 'First text')), 'operator', 'later.csv');
  assert.deepEqual(counts(later.body), ['loaded', 1, 2, 1]);
  const held = (await get<ImportDetailT>(`/imports/${later.body.id}`)).outcomes[0]!;
  assert.deepEqual([held.row, held.reason, held.detail, held.caseId], [2, 'changed_existing_case', 'Differs from the saved case in summary', null]);
  assert.equal((await allCases()).find(c => c.reference === 'T-1')!.summary, 'First text');
  assert.equal((await send(file(row(9, 'x', { reference: 'CASE-001' })))).body.quarantined, 1, 'a seeded case is not taken over either');
  await assert.rejects(asApi(NORTHLINE.id, tx => tx.query("UPDATE service_case SET summary = 'x'")), /permission denied/);
});

test('reconciliation is computed from the database and matches the expected baseline', async () => {
  assert.deepEqual((await get<ReconciliationT>('/reconciliation')).cases.medianMinutesToFirstAssignment, null);
  await send(INTAKE); await send(DRIFT);
  const r = await get<ReconciliationT>('/reconciliation', 'auditor'), { intake, baseline } = expected;
  assert.deepEqual([r.balanced, r.files, r.reasons], [true, { loaded: 1, held: 1 }, intake.quarantined]);
  assert.deepEqual(r.rows, { inLoadedFiles: intake.rawRows, accepted: intake.accepted, duplicates: intake.exactDuplicatesIgnored, quarantined: 6 });
  assert.deepEqual(r.cases, { total: intake.accepted, internal: intake.internal, restricted: intake.restricted, reassigned: baseline.casesReassigned, reassignments: baseline.totalReassignments,
    triageMinutes: baseline.totalTriageMinutes, medianMinutesToFirstAssignment: baseline.medianMinutesToFirstAssignment });
  // The labels are read by this test only, to check the cases against the fourth baseline value.
  const assignable = new Set(fixture('case-labels.csv').split('\n').filter(l => l.includes(',assign,')).map(l => l.split(',')[0])), cases = (await allCases()).filter(c => assignable.has(c.reference));
  assert.deepEqual({ cases: cases.length, reassigned: cases.filter(c => c.reassignments).length, triageMinutes: cases.reduce((n, c) => n + c.triageMinutes, 0) }, baseline.assignable);
  await t.owner.query('DELETE FROM import_row WHERE row_number = 17');
  assert.equal((await get<ReconciliationT>('/reconciliation')).balanced, false, 'a lost row is noticed');
});

test('cases for other modules hold no expected answers and no restricted text', async () => {
  await send(INTAKE);
  const cases = await allCases(), fromWorker = await withTenant(t.workerPool, NORTHLINE.id, tx => readCases(tx, { limit: 1000 }));
  assert.deepEqual(fromWorker, cases);
  for (const c of cases) {
    assert.deepEqual(Object.keys(c).sort(), ['classification', 'firstAssignedAt', 'id', 'openedAt', 'reassignments', 'reference', 'source', 'summary', 'triageMinutes']);
    assert.equal(c.summary === null, c.classification === 'restricted');
  }
  const restricted = INTAKE.split('\n').filter(l => l.includes(',restricted,')).map(l => l.split(',restricted,')[1]!.replaceAll('"', ''));
  const everything = JSON.stringify([cases, await get('/imports'), await get(`/imports/${cases[0]!.source.importId}`)]);
  assert.equal(restricted.length, 4); for (const s of restricted) assert.ok(!everything.includes(s), 'restricted text');
  for (const f of ['fields', 'csv', 'rules', 'contract', 'cases', 'index']) assert.ok(!readFileSync(new URL(`${f}.ts`, import.meta.url), 'utf8').includes('case-labels'), f);
  await assert.rejects(withTenant(t.workerPool, NORTHLINE.id, tx => tx.query('SELECT content FROM import_batch')), /permission denied/);
});

test('two identical imports at the same moment create each case once', async () => {
  for (let round = 0; round < 3; round++) {
    await t.owner.query('TRUNCATE case_restriction, import_row, import_batch'); await t.owner.query('DELETE FROM service_case WHERE classification IS NOT NULL');
    const both = await Promise.all([send(INTAKE), send(INTAKE)]);
    assert.deepEqual(both.map(r => r.status), [201, 201]);
    assert.deepEqual(both.map(r => r.body.accepted).sort(), [0, 100]); assert.equal((await saved()).cases, 100);
  }
  const repeats = await Promise.all([1, 2, 3].map(() => send(file(row(1)), 'operator', 'export.csv', 'same-import-key')));
  assert.equal(new Set(repeats.map(r => r.body.id)).size, 1, 'one request sent three times is one import');
});

test('two approvals at the same moment load the file once', async () => {
  const { mapping } = (await propose((await send(DRIFT)).body.id)).body, replies = await Promise.all([approve(mapping.id), approve(mapping.id)]);
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 409]); assert.equal((await saved()).cases, 5);
});

test('unreadable files are refused whole; readable ones keep their good rows', async () => {
  const before = await saved(), noRows = HEADER, twice = `${HEADER},summary\n${row(1)},x`, unnamed = `${HEADER},\n${row(1)},`;
  for (const csv of [file(`${row(1)}"`), file(row(1, '"open')), file(row(1, '"a"b')), noRows, '\n\n', twice, unnamed, file(...Array(1001).fill('x'))]) {
    const r = await send(csv);
    assert.deepEqual([r.status, r.reason], [422, 'invalid_csv'], csv.slice(-40));
  }
  for (const csv of ['', 'a\u0000b', 'a\ud800b']) assert.equal((await send(csv)).reason, 'invalid_body');
  const big = file(row(1, 'x'.repeat(MAX_REQUEST_BYTES)));
  assert.equal((await send(big)).status, 413);
  assert.deepEqual(await saved(), before, 'nothing was saved');

  const windows = `\uFEFF${file(row(1, '"Said ""no"", then\nleft"'), row(2), `${row(3)},extra`, 'T-4,northline')}`.replaceAll('\n', '\r\n');
  const ok = await send(windows), rows = (await get<ImportDetailT>(`/imports/${ok.body.id}`)).outcomes;
  assert.deepEqual(rows.map(r => [r.row, r.reason]), [[2, null], [3, null], [4, 'wrong_column_count'], [5, 'unclear_row']]);
  assert.equal((await allCases()).find(c => c.reference === 'T-1')!.summary, 'Said "no", then\r\nleft');
  assert.equal((await send(file(row(5)).split('\n').map(l => l.split(',').reverse().join(',')).join('\n'))).body.accepted, 1, 'column order does not matter');
  for (const [csv, missing, unknown] of [[file(row(6)).replace(',summary', ',notes'), ['summary'], ['notes']], [`${HEADER},priority\n${row(6)},low`, [], ['priority']]] as const) {
    const held = (await send(csv)).body; assert.deepEqual([held.status, held.missingColumns, held.unknownColumns], ['held', missing, unknown]);
  }
});

test('a file without a header is refused whole, and its text is kept nowhere', async () => {
  const secret = 'Disciplinary meeting for a named person', before = await saved(), first = row(1, secret, { classification: 'restricted' });
  const files = [[first, row(2)].join('\n'), [`${first},extra`, `${row(2)},extra`].join('\n'), file(first).replaceAll(',', ';'), `Dear team\n${secret}`, `${HEADER.replace(',summary', '')}\n${first}`,
    `reference,organization,summary,a,b,c,d,${secret}\n${first}`];
  for (const csv of files) { const r = await send(csv); assert.deepEqual([r.status, r.reason], [422, 'invalid_csv'], csv.slice(0, 40)); assert.ok(!JSON.stringify(r.body).includes(secret)); }
  assert.deepEqual([await saved(), await where(secret)], [before, []]);
  // Text in a real file stays in the file and, once loaded, in the case.
  const held = (await send(DRIFT.replace('Account locked after holiday', secret))).body.id;
  assert.deepEqual(await where(secret), ['import_batch']); assert.deepEqual(await where('short_description'), ['idempotency', 'import_batch']);
  await approve((await propose(held)).body.mapping.id); assert.deepEqual(await where(secret), ['import_batch', 'service_case']);
});

test('an upgrade hides cases and held files saved before the rules for restricted text', async () => {
  const text = 'Pay dispute from before', upgrade = readFileSync(new URL('../../packages/persistence/migrations/018_restrict_saved_cases.sql', import.meta.url), 'utf8');
  await send(file(row(801, text), row(802, text), row(803, text), row(804, text), row(804, text, { classification: 'restricted' })));
  await send(file(row(801, text, { classification: 'restricted' }), row(802, text, { triage_minutes: '99' }), row(803, text, { classification: 'Restricted' })));
  // As an older version left them: still internal, with the reference shown on the bad row, and a held file whose first row became its column names.
  await t.owner.query("UPDATE service_case SET classification='internal' WHERE reference IN ('T-801','T-803','T-804')");
  await t.owner.query("UPDATE import_row SET reference='T-803' WHERE reason='invalid_value' AND detail LIKE 'classification is%'");
  const held = (await send(DRIFT)).body.id, { columns } = (await t.owner.query('SELECT columns FROM import_batch WHERE id=$1', [held])).rows[0];
  // Too few columns, and enough columns but too few known names.
  const bad = [['reference', 'organization', 'opened_at', 'summary', text], ['T-9', 'northline', text, 'a', 'b', 'c', 'd', 'e']], old = bad.map(() => randomUUID());
  for (const [i, first] of bad.entries()) await t.owner.query("INSERT INTO import_batch (id, tenant_id, file_name, content, file_hash, columns, layout, file_rows, status, imported_by) VALUES ($1,$2,'old.csv','x',encode(sha256('x'),'hex'),$3,'old',1,'held',$4)", [old[i], NORTHLINE.id, first, id('operator')]);
  try {
    await t.owner.query(upgrade);
    assert.deepEqual(await Promise.all(['T-801', 'T-802', 'T-803', 'T-804'].map(async r => (await caseOf(r))[0])), ['restricted', 'internal', 'restricted', 'restricted']);
    const names = async (batch: string) => (await t.owner.query('SELECT columns FROM import_batch WHERE id=$1', [batch])).rows[0].columns;
    for (const [i, first] of bad.entries()) assert.deepEqual(await names(old[i]!), first.map((_, n) => `hidden column ${n + 1}`));
    assert.deepEqual(await names(held), columns, 'an ordinary held file keeps its names');
  } finally { await t.owner.query('DELETE FROM import_batch WHERE id = ANY($1)', [[...old, held]]); }
});

test('an upgrade also finds rows saved without a reference, and mappings made from a file without a header', async () => {
  const text = 'Words from before', upgrade = readFileSync(new URL('../../packages/persistence/migrations/022_restrict_remaining_records.sql', import.meta.url), 'utf8');
  await send(file(row(821, text), row(822, text), row(823, text)));
  // T-822 is refused for its date and is internal; T-823 is only mentioned.
  await send(file(row(821, `${text}, see T-823`, { classification: 'Restricted' }), row(822, text, { opened_at: 'never' })));
  await t.owner.query("UPDATE service_case SET classification='internal' WHERE reference = 'T-821'");
  const batch = randomUUID(), mapping = randomUUID();
  await t.owner.query("INSERT INTO import_batch (id, tenant_id, file_name, content, file_hash, columns, layout, file_rows, status, imported_by) VALUES ($1,$2,'old.csv','y',encode(sha256('y'),'hex'),'{hidden column 1,hidden column 2}','bad',1,'held',$3)", [batch, NORTHLINE.id, id('operator')]);
  await t.owner.query("INSERT INTO data_mapping (id, tenant_id, version, layout, fields, proposed_by) VALUES ($1,$2,900,'bad',$3,$4)", [mapping, NORTHLINE.id, { summary: text }, id('operator')]);
  const others = async () => (await t.owner.query('SELECT id, status, fields FROM data_mapping WHERE id <> $1 ORDER BY id', [mapping])).rows, before = await others();
  try {
    await t.owner.query(upgrade);
    assert.deepEqual(await Promise.all(['T-821', 'T-822'].map(async r => (await caseOf(r))[0])), ['restricted', 'internal']);
    assert.deepEqual((await t.owner.query('SELECT status, fields FROM data_mapping WHERE id=$1', [mapping])).rows, [{ status: 'replaced', fields: { summary: 'hidden column' } }]); assert.deepEqual(await others(), before);
    assert.ok(!JSON.stringify(await get('/imports')).includes(text));
  } finally { await t.owner.query('DELETE FROM data_mapping WHERE id=$1', [mapping]); await t.owner.query('DELETE FROM import_batch WHERE id=$1', [batch]); }
});

/** As an old version left them: every case still internal, and refused rows with the reference they came with. */
const asBefore = async () => { await t.owner.query("UPDATE service_case SET classification='internal' WHERE classification IS NOT NULL"); };
const migration = (name: string) => readFileSync(new URL(`../../packages/persistence/migrations/${name}.sql`, import.meta.url), 'utf8');
/** Another organization's file, saved as it is. */
const plant = (org: typeof NORTHLINE, csv: string) => t.owner.query(`INSERT INTO import_batch (id, tenant_id, file_name, content, file_hash, columns, layout, file_rows, status, imported_by, loaded_at)
  VALUES ($1,$2,'planted.csv',$3,encode(sha256(convert_to($3,'UTF8')),'hex'),$4,'planted',1,'loaded',$5,now())`, [randomUUID(), org.id, csv, [...FIELDS], id('operator', org)]);
const hiddenNow = async (org = NORTHLINE) => (await t.owner.query("SELECT reference FROM service_case WHERE classification='restricted' AND tenant_id=$1 ORDER BY reference", [org.id])).rows.map(r => r.reference);

test('an upgrade finds a restricted row that was refused for another reason, and hides nothing else', async () => {
  const no = { classification: 'restricted', opened_at: 'never' }, q = (s: string) => `"${s}"`, numbers = Array.from({ length: 16 }, (_, i) => 841 + i);
  await send(file(...numbers.map(n => row(n))));
  await send(file(row(841, 'Words', no), row(842, 'Words', { opened_at: 'never' }), row(843, q('See T-844, restricted, northline\nT-844,northline,x,x,1,1,restricted'), { ...no, classification: '"restricted"' }),
    row(845, 'restricted', { opened_at: 'never' }), row(846, 'Words', { ...no, organization: 'harborview' }), `${row(847, 'Words', no)},extra`, row(848, q('She said ""T-849"", twice'), { ...no, reassignments: 'x' }), row(850, 'Words', { ...no, reference: 'T-850x' })));
  await send(`\uFEFF${file('', row(851, 'Words', no)).replaceAll('\n', '\r\n')}\r\n`);
  await send(file(row(852, 'Words', no)).replaceAll('\n', '\r'));
  const mapped = (await send(file(row(853, 'Words', no), row(854, 'Words', { opened_at: 'never' })).replace('reference', 'ticket').replace('classification', 'label'))).body.id;
  await approve((await propose(mapped, { ...STANDARD, reference: 'ticket', classification: 'label' })).body.mapping.id);
  await send(file(row(855, 'Words', no)).replace(',summary', ',held_notes')); // Still held, so nothing in it counts.
  const live = await hiddenNow(), expected = [841, 843, 848, 851, 852, 853].map(n => `T-${n}`); assert.deepEqual(live, expected, 'what loading them now hides');
  await asBefore(); await t.owner.query(migration('029_restrict_from_files'));
  assert.deepEqual(await hiddenNow(), expected);
});

test('read by the upgrade and by the platform, many odd files name the same cases', async () => {
  // Every value is one of the awkward ones, in an order that is the same each time.
  let seed = 7; const pick = <T>(list: readonly T[]) => list[(seed = (seed * 1103515245 + 12345) % 2147483648) % list.length]!;
  const texts = ['Printer jams', '"a, T-863"', '"line\nT-864,northline,x,x,1,1,restricted,y"', '"say ""no"""', '""', '', 'T-865 restricted', '"\r\n"', 'internal', '"x,internal,y"'];
  await send(file(...Array.from({ length: 30 }, (_, i) => row(860 + i))));
  const expected = new Set<string>(); let odd = 0;
  for (let f = 0; f < 40; f++) {
    const csv = [HEADER, ...Array.from({ length: 6 }, () => `${row(860 + pick(Array.from({ length: 34 }, (_, i) => i)), pick(texts), { opened_at: pick(['never', '2026-12-01T08:00:00Z']), organization: pick(['northline', 'northline', 'northline', 'harborview']), classification: pick(['internal', 'internal', 'internal', 'internal', '"internal"', 'restricted', 'Restricted', 'internal ', '']) })}${pick(['', '', '', '', ',more'])}`)].join(pick(['\n', '\r\n', '\r'])) + pick(['', '\n', '\n\n']);
    const [head, ...rows] = parseCsv(csv); await plant(NORTHLINE, csv); odd += rows.length;
    for (const r of restrictedReferences(rows, head!.fields, STANDARD, 'northline').keys()) if (Number(r.slice(2)) < 890) expected.add(r);
  }
  assert.ok(expected.size > 5 && expected.size < 28 && odd >= 240, `${expected.size} of 30 cases, ${odd} rows`);
  await t.owner.query(migration('029_restrict_from_files')); assert.deepEqual(await hiddenNow(), [...expected].sort());
});

test('an upgrade keeps organizations apart', async () => {
  for (const by of ['operator', 'harbor-operator']) await send(file(...[871, 872].map(n => row(n, 'Words', by === 'operator' ? {} : { organization: 'harborview' }))), by);
  assert.deepEqual((await t.owner.query("SELECT count(*)::int AS n FROM service_case WHERE classification='internal'")).rows[0].n, 4);
  // In Northline's file: its own row for 871, and Harborview's for 872. Neither may touch Harborview's cases, and the second not Northline's either.
  await send(file(row(871, 'Words', { classification: 'restricted', opened_at: 'never' }), row(872, 'Words', { organization: 'harborview', classification: 'restricted' })));
  for (const name of ['022_restrict_remaining_records', '029_restrict_from_files']) { await asBefore(); await t.owner.query(migration(name)); assert.deepEqual([await hiddenNow(), await hiddenNow(HARBOR)], [['T-871'], []], name); }
});

test('what a refused row called restricted stays so when its case arrives later', async () => {
  const text = 'Payroll dispute', no = { classification: 'restricted', opened_at: 'never' }, hidden = ['restricted', null], open = ['internal', text];
  const why = async (importId: string) => (await get<ImportDetailT>(`/imports/${importId}`, 'auditor')).outcomes.map(o => [o.outcome, o.detail]), because = (where: string) => `The text is hidden, because row ${where} does not call the case internal`;
  await t.owner.query("DELETE FROM event WHERE envelope->>'type'='case.restricted'");
  const early = (await send(file(row(900, text), row(901, text, no), row(902, text, { ...no, organization: 'harborview' })), 'operator', 'early.csv')).body; assert.deepEqual(counts(early), ['loaded', 1, 0, 2]);
  await send(file(row(901, text, { ...no, opened_at: 'x' })), 'operator', 'second.csv');
  const later = (await send(file(row(901, text), row(902, text), row(901, text)))).body; assert.deepEqual(counts(later), ['loaded', 2, 1, 0]);
  assert.deepEqual([await caseOf('T-901'), await caseOf('T-902')], [hidden, open]);
  assert.deepEqual(await why(later.id), [['accepted', because('3 of "early.csv"')], ['accepted', null], ['duplicate', because('3 of "early.csv"')]], 'the first row that said so');
  const [event] = (await t.owner.query("SELECT envelope->'data' AS data FROM event WHERE envelope->>'type'='case.restricted'")).rows; assert.deepEqual([event.data.importId, event.data.caseIds.length], [later.id, 1]);
  // In the same file, and a row that calls its own case restricted needs no reason.
  const same = (await send(file(row(903, text, no), row(903, text), row(904, text, { classification: 'restricted' })))).body; assert.deepEqual((await why(same.id)).slice(1), [['accepted', because('2 of this file')], ['accepted', null]]);
  // Another organization with the same reference.
  await send(file(row(901, text, { organization: 'harborview' })), 'harbor-operator'); assert.deepEqual((await t.owner.query("SELECT classification FROM service_case WHERE reference='T-901' AND tenant_id=$1", [HARBOR.id])).rows, [{ classification: 'internal' }]);
  for (const sql of ['DELETE FROM case_restriction', "UPDATE case_restriction SET reference='X'"]) await assert.rejects(asApi(NORTHLINE.id, tx => tx.query(sql)), /permission denied/);
  assert.equal((await asApi(HARBOR.id, tx => tx.query('SELECT 1 FROM case_restriction'))).rowCount, 0);
});

test('the same for files that wait, whichever is loaded first, and for imports at the same time', async () => {
  const text = 'Payroll dispute', no = { classification: 'restricted', opened_at: 'never' }, notes = (...rows: string[]) => file(...rows).replace(',summary', ',notes');
  // Both wait and are confirmed together; then one waits while the other loads at once, each way round.
  await send(notes(row(911, text, no))); const last = (await send(notes(row(911, text), row(912, text)))).body.id;
  await send(file(row(913, text, no))); await send(notes(row(913, text), row(914, text, no))); await send(file(row(914, text))); assert.deepEqual(await caseOf('T-914'), ['internal', text], 'a waiting file says nothing yet');
  assert.equal((await approve((await propose(last, { ...STANDARD, summary: 'notes' })).body.mapping.id)).status, 200);
  assert.deepEqual(await Promise.all([911, 912, 913, 914].map(async n => (await caseOf(`T-${n}`))[0])), ['restricted', 'internal', 'restricted', 'restricted']);
  const numbers = Array.from({ length: 8 }, (_, i) => 920 + i), sent = await Promise.all(numbers.flatMap(n => [send(file(row(n, text, no))), send(file(row(n, text)))]));
  assert.ok(sent.every(r => r.status === 201)); assert.deepEqual(await Promise.all(numbers.map(async n => (await caseOf(`T-${n}`))[0])), numbers.map(() => 'restricted'));
});

test('an upgrade remembers what earlier files said', async () => {
  const text = 'Payroll dispute', no = { classification: 'restricted', opened_at: 'never' }, all = async () => (await t.owner.query('SELECT reference, batch_id, row_number FROM case_restriction ORDER BY tenant_id, reference')).rows;
  await send(file(row(930, '"Two\nlines, and ""quotes"""'), '', row(931, text, no), row(932, text, { ...no, organization: 'harborview' }), row(931, text, no), row(933, text, { ...no, reference: 'not one' }))); await send(file(row(931, text), row(932, text)));
  await send(file(row(934, text, no)).replace(',summary', ',notes')); const before = await all(); assert.deepEqual(before.map(r => [r.reference, r.row_number]), [['T-931', 4]]);
  // As it was between migrations 029 and 032.
  await asBefore(); const db = await t.owner.connect();
  try {
    await db.query('BEGIN'); await db.query('DROP TABLE case_restriction'); await db.query(migration('032_keep_restrictions')); await db.query('COMMIT');
  } finally { await db.query('ROLLBACK'); db.release(); }
  assert.deepEqual(await all(), before); assert.deepEqual(await hiddenNow(), ['T-931']);
  await send(file(row(931, text, { summary: 'Other words' }))); assert.equal((await caseOf('T-931'))[0], 'restricted');
});

const D1 = '2026-12-01T08:00:00Z';
/** A row with a comma too many in its summary. */
const uneven = (n: number, more = {}) => row(n, 'Fraud, by a manager', { classification: 'restricted', ...more });
test('a restricted row with the wrong number of values hides its case, in any order and in files that wait', async () => {
  const text = 'Payroll dispute', label = async (...ns: number[]) => Promise.all(ns.map(async n => (await caseOf(`T-${n}`))[0])), rowsOf = async (importId: string) => (await get<ImportDetailT>(`/imports/${importId}`, 'auditor')).outcomes;
  await send(file(row(701, text), row(702, text), row(703, text)));
  const later = (await send(file(uneven(701), uneven(702, { organization: 'harborview' }), 'x,T-703,northline'), 'operator', 'later.csv')).body; assert.deepEqual(counts(later), ['loaded', 0, 0, 3]);
  assert.deepEqual(await label(701, 702, 703), ['restricted', 'internal', 'internal'], 'only the case that is certain');
  const said = await rowsOf(later.id); assert.deepEqual(said.map(r => [r.reason, r.reference]), [['wrong_column_count', 'T-701'], ['unclear_row', null], ['unclear_row', null]], 'the hidden case is named, and nothing of the others');
  assert.match(said[0]!.detail!, /9 values for 8 columns\. The text of T-701 is hidden/); assert.match(said[1]!.detail!, /No case of this organization can be read from it for certain/); assert.equal((await get<ReconciliationT>('/reconciliation')).reasons.unclear_row, 2);
  // Before its case, in the same file on either side, and with the label internal: a shifted label proves nothing.
  await send(file(uneven(704))); const after = (await send(file(row(704, text), uneven(705), row(705, text), row(706, text), uneven(706), row(707, text), uneven(707, { classification: 'internal' })))).body;
  assert.deepEqual(await label(704, 705, 706, 707), Array(4).fill('restricted')); assert.match((await rowsOf(after.id)).find(r => r.row === 4)!.detail!, /row 3 of this file/);
  // Waiting files, through a mapping with other names.
  const other = (csv: string) => csv.replace('reference', 'ticket').replace(',summary', ',notes'), first = (await send(other(file(uneven(708), row(709, text))))).body.id; await send(other(file(row(708, text), uneven(709), row(710, text)))); await send(file(row(711, text))); await send(other(file(uneven(711))));
  assert.deepEqual(await label(711), ['internal'], 'a waiting file says nothing yet'); assert.equal((await approve((await propose(first, { ...STANDARD, reference: 'ticket', summary: 'notes' })).body.mapping.id)).status, 200);
  assert.deepEqual(await label(708, 709, 710, 711), ['restricted', 'restricted', 'internal', 'restricted']);
  assert.ok(!JSON.stringify([await rowsOf(later.id), (await t.owner.query('SELECT envelope FROM event')).rows]).includes('Fraud'));
});

test('the same for imports at the same time, and for each organization apart', async () => {
  const numbers = Array.from({ length: 8 }, (_, i) => 720 + i), sent = await Promise.all(numbers.flatMap(n => [send(file(uneven(n))), send(file(row(n))), send(file(row(n, 'Words', { organization: 'harborview' })), 'harbor-operator')]));
  assert.ok(sent.every(r => r.status === 201)); assert.deepEqual([await hiddenNow(), await hiddenNow(HARBOR)], [numbers.map(n => `T-${n}`), []]);
});

const remembered = async () => [(await t.owner.query('SELECT reference, batch_id, row_number FROM case_restriction ORDER BY tenant_id, reference')).rows, (await t.owner.query('SELECT batch_id, row_number, reason, detail, reference FROM import_row ORDER BY batch_id, row_number')).rows] as const;
const runs = async (...names: string[]) => { const db = await t.owner.connect(); try { await db.query('BEGIN'); for (const n of names) await db.query(migration(n)); await db.query('COMMIT'); } finally { await db.query('ROLLBACK'); db.release(); } };
/** Puts back what was saved before the uneven rows were read. `known` are the references that migration 032 already remembered. Under the reason `unclear_row`, migration 033 skips the rows and 035 reads them. */
async function before033(known: string[], reason: string) {
  await t.owner.query('DELETE FROM case_restriction WHERE reference <> ALL($1)', [known]); await t.owner.query("UPDATE import_row SET reason=$1, reference=NULL, detail=split_part(detail, '.', 1) || $2 WHERE reason IN ('wrong_column_count','unclear_row')", [reason, reason === 'unclear_row' ? '. No case of this organization can be read from it for certain, so it hides nothing' : '']);
  await asBefore(); await t.owner.query("UPDATE service_case SET classification=NULL WHERE reference LIKE 'CASE-%'");
}
test('an upgrade reads the uneven rows of earlier files and reaches the seeded cases', async () => {
  try {
    await send(file(row(730, '"Two\nlines, and ""quotes"""'), '', uneven(731), uneven(732, { organization: 'harborview' }), 'x', row(1, 'Words', { reference: 'CASE-002', classification: 'restricted', opened_at: 'never' }))); await send(file(row(731), row(732)));
    await send(file(row(733), uneven(733)).replace(',summary', ',held_notes'));
    const mapped = (await send(file(uneven(734), row(735)).replace('reference', 'ticket'))).body.id; await approve((await propose(mapped, { ...STANDARD, reference: 'ticket' })).body.mapping.id); await send(file(row(734)));
    await send(file(uneven(731, { organization: 'harborview' })), 'harbor-operator'); const before = await remembered(); assert.deepEqual(before[0].map(r => r.reference), ['CASE-002', 'T-731', 'T-734', 'T-731']);
    for (const reason of ['wrong_column_count', 'unclear_row']) {
      await before033(['CASE-002'], reason); await runs('033_uneven_rows', '035_count_uneven_rows');
      assert.deepEqual(await remembered(), before, reason); assert.deepEqual([await hiddenNow(), await hiddenNow(HARBOR)], [['CASE-002', 'T-731', 'T-734'], []]);
    }
  } finally { await t.owner.query(`UPDATE service_case SET classification=NULL WHERE reference='CASE-002'`); }
});

test('an upgrade and the platform read many odd rows the same way, and nothing hidden by the older rule becomes readable', async () => {
  // The same files each time, in several column orders. Only rows with the wrong number of values, so everything remembered comes from them.
  let seed = 11; const pick = <T>(list: readonly T[]) => list[(seed = (seed * 1103515245 + 12345) % 2147483648) % list.length]!;
  const odd = ['Printer jams', '"a, T-863"', '"line\nT-864,northline,x,x,1,1,restricted,y"', '"say ""no"""', '""', '', 'T-865', 'northline', 'harborview', '"\r\n"', 'internal', '7', D1], ns = Array.from({ length: 30 }, (_, i) => 860 + i);
  const [ref, org, ...rest] = FIELDS, dates = rest.slice(0, 5), orders = [FIELDS, FIELDS, [org, ref, ...rest], ['summary', ...FIELDS.slice(0, 7)], ['summary', org, ...dates, ref], [ref, org, 'summary', ...dates], [...FIELDS, 'note'], ['note', ...FIELDS]] as string[][];
  await approve((await propose((await send([orders[7]!.join(','), 'x'].join('\n'))).body.id, STANDARD)).body.mapping.id);
  await send(file(...ns.map(n => row(n))));
  for (let f = 0; f < 40; f++) {
    const order = orders[f % orders.length]!, rows = Array.from({ length: 8 }, () => {
      const v: Record<string, string> = { reference: `T-${pick(ns)}`, organization: pick(['northline', 'northline', 'northline', 'harborview']), opened_at: pick([D1, D1, 'never']), first_assigned_at: D1, reassignments: '1', triage_minutes: '5', classification: pick(['internal', 'restricted', 'restricted', '']), summary: pick(odd), note: pick(odd) };
      const cells = order.map(c => v[c]!), text = order.indexOf('summary');
      if (pick([0, 0, 1])) cells.splice(pick([0, 1, 2, 5, 7, text, text]), pick([1, 2, 3])); else for (let i = pick([1, 1, 2, 3]); i > 0; i--) cells.splice(pick([0, 2, 7, text, text, text, text + 1]), 0, pick(odd));
      return cells.join(',');
    });
    assert.equal((await send([order.join(','), ...rows].join(pick(['\n', '\r\n', '\r'])) + pick(['', '\n', '\n\n']))).status, 201);
  }
  // The reference is lost, and the older rule takes a word of the text for it.
  await send(`summary,${FIELDS.slice(0, 7).join(',')}\nFraud, by,HR,northline,${D1},never,1,5,restricted`);
  await send(`${ref},${org},opened_at,summary,${dates.slice(1)}\nT-860,northline,${D1},1,5,restricted`); // One date, which must not count as both.
  const live = await remembered(), hidden = await hiddenNow(), n = (rows: readonly { reason: string }[], reason: string) => rows.filter(r => r.reason === reason).length;
  assert.ok(hidden.length > 10 && n(live[1], 'wrong_column_count') > 40 && n(live[1], 'unclear_row') > 80, `${hidden.length} of 30 cases, ${n(live[1], 'wrong_column_count')} rows with a case, ${n(live[1], 'unclear_row')} without`);
  await before033([], 'unclear_row'); await runs('033_uneven_rows', '035_count_uneven_rows'); assert.deepEqual(await remembered(), live); assert.deepEqual(await hiddenNow(), hidden);

  await before033([], 'wrong_column_count'); await runs('033_uneven_rows'); const then = [await remembered(), await hiddenNow()] as const; await runs('035_count_uneven_rows'); const now = [await remembered(), await hiddenNow()] as const;
  assert.ok(then[1].every(r => now[1].includes(r)), 'still hidden'); assert.deepEqual(then[0][0].filter(r => !now[0][0].some(x => JSON.stringify(x) === JSON.stringify(r))), [], 'still explained by the same row'); assert.deepEqual(now[1], [...new Set([...then[1], ...hidden])].sort());
  const found = then[0][1].flatMap((r, i) => r.reason === 'wrong_column_count' ? [now[0][1][i]!] : []); assert.ok(found.length > n(live[1], 'wrong_column_count')); const both = now[0][0].map(x => x.reference), exist = ns.map(n => `T-${n}`);
  for (const r of found) assert.ok(r.reason === 'wrong_column_count' && r.detail.includes(`The text of ${r.reference ?? 'its case'}`) && (r.reference === null || both.includes(r.reference)), JSON.stringify(r));
  for (const [i, r] of now[0][1].entries()) if (r.reference !== live[1][i]!.reference) assert.ok(r.reference === null || exist.includes(r.reference), `not a case: ${JSON.stringify(r)}`);
  const older = found.filter(r => live[1].some(x => x.batch_id === r.batch_id && x.row_number === r.row_number && x.reason === 'unclear_row')), unnamed = older.filter(r => r.reference === null).length;
  assert.ok(unnamed === 1 && older.length - unnamed > 10, `${older.length} rows only the older rule read, ${unnamed} of them not named`);
});

test('as many files as can wait, full of uneven rows, are approved in a small part of the time one transaction has', async () => {
  const names = [...FIELDS, ...Array.from({ length: 32 }, (_, i) => `c${i.toString(36)}`)], csv = [names.join(','), ...Array.from({ length: 1000 }, () => ','.repeat(13))].join('\n');
  let last = ''; for (let i = 0; i < 20; i++) { const r = await send(csv); assert.deepEqual([r.status, r.body.status, r.body.rows], [201, 'held', 1000]); last = r.body.id; }
  assert.equal((await send(csv)).reason, 'too_many_held'); const { mapping } = (await propose(last, STANDARD)).body, start = performance.now(), done = await approve(mapping.id), ms = performance.now() - start;
  assert.deepEqual([done.status, done.body.imports?.length], [200, 20]); assert.ok(done.body.imports.every((i: ImportT) => i.quarantined === 1000)); assert.ok(ms < 10_000, `${Math.round(ms)} of the 20,000 ms`);
});

test('a row that calls a seeded case restricted hides it, and nothing else about it changes', async () => {
  const seeded = async () => (await t.owner.query("SELECT tenant_id, category, summary, classification FROM service_case WHERE reference='CASE-001' ORDER BY tenant_id")).rows, before = await seeded(), secret = { reference: 'CASE-001', classification: 'restricted' };
  try {
    await send(file(row(1, 'Words', { reference: 'CASE-001' }))); assert.deepEqual(await seeded(), before, 'an internal row takes nothing over');
    const r = (await send(file(row(1, 'Words', secret), row(740)))).body, [first] = (await get<ImportDetailT>(`/imports/${r.id}`)).outcomes; assert.match(first!.detail!, /The saved text is now hidden/);
    assert.deepEqual(await seeded(), before.map(c => c.tenant_id === NORTHLINE.id ? { ...c, classification: 'restricted' } : c));
    const totals = await get<ReconciliationT>('/reconciliation'); assert.deepEqual([totals.balanced, totals.cases.total, totals.cases.restricted], [true, 1, 0], 'it did not come from a file');
  } finally { await t.owner.query("UPDATE service_case SET classification=NULL WHERE reference='CASE-001'"); }
});

test('a label nobody knows hides the text of a saved case', async () => {
  for (const [i, label] of ['Restricted', 'restricted ', 'confidential', ''].entries()) {
    await send(file(row(810 + i, 'Ordinary words'))); await send(file(row(810 + i, 'Ordinary words', { classification: label })));
    assert.deepEqual(await caseOf(`T-${810 + i}`), ['restricted', null], JSON.stringify(label));
  }
});

test('a case that any row calls restricted has its text hidden, and nothing shows it again', async () => {
  const secret = { classification: 'restricted' }, text = 'Payroll dispute', hidden = ['restricted', null];
  await t.owner.query("DELETE FROM event WHERE envelope->>'type'='case.restricted'");
  await send(file(row(1, text), row(2, text), row(3, text)));
  const later = (await send(file(row(1, text, secret)))).body, [outcome] = (await get<ImportDetailT>(`/imports/${later.id}`, 'auditor')).outcomes;
  assert.deepEqual([outcome!.reason, outcome!.detail], ['changed_existing_case', 'Differs from the saved case in classification. The saved text is now hidden']);
  assert.deepEqual(await caseOf('T-1'), hidden, 'a later file');
  await send(file(row(2, 'Other words', { ...secret, triage_minutes: 'many' }))); assert.deepEqual(await caseOf('T-2'), hidden, 'a row that is bad in another way');
  const both = (await send(file(row(4, text), row(4, text, secret), row(4, text)))).body; assert.deepEqual(counts(both), ['loaded', 1, 1, 1]); assert.deepEqual(await caseOf('T-4'), hidden, 'the same file');
  await send(file(row(5, text, { ...secret, opened_at: 'never' }), row(5, text))); assert.deepEqual(await caseOf('T-5'), hidden, 'an earlier row of the same file');
  const mapped = (await send(file(row(3, text, secret)).replace(',summary', ',notes'))).body.id, mapping = (await propose(mapped, { ...STANDARD, summary: 'notes' })).body.mapping.id;
  assert.deepEqual(await caseOf('T-3'), ['internal', text], 'nothing in a held file counts yet'); await approve(mapping); assert.deepEqual(await caseOf('T-3'), hidden, 'on approval');
  await send(file(row(6, text))); await send(file(row(6, text, secret)).replace(',summary', ',notes')); assert.deepEqual(await caseOf('T-6'), hidden, 'an approved mapping');
  await send(file(row(1, text), row(3, text))); assert.deepEqual([await caseOf('T-1'), await caseOf('T-3')], [hidden, hidden], 'an internal row does not undo it');
  const worker = await withTenant(t.workerPool, NORTHLINE.id, tx => readCases(tx)); assert.ok(!JSON.stringify(worker).includes(text));
  // Another organization's row, or one whose reference is not valid, says nothing about this case.
  await send(file(row(7, text), row(7, text, { ...secret, organization: 'harborview' }))); await send(file(row(7, text, secret)), 'harbor-operator'); assert.deepEqual(await caseOf('T-7'), ['internal', text]);
  const r = await get<ReconciliationT>('/reconciliation'); assert.deepEqual([r.balanced, r.cases.internal, r.cases.restricted], [true, 1, 6]);
  const events = (await t.owner.query("SELECT envelope->'data' AS data FROM event WHERE envelope->>'type'='case.restricted' ORDER BY seq")).rows.map(e => e.data);
  assert.deepEqual([events.length, events[0].importId, events[0].caseIds.length], [6, later.id, 1]); assert.ok(!JSON.stringify(events).includes(text));
  await assert.rejects(asApi(NORTHLINE.id, tx => tx.query("UPDATE service_case SET classification = 'internal'")), /permission denied/);
  await assert.rejects(withTenant(t.workerPool, NORTHLINE.id, tx => tx.query("SELECT restrict_cases('{T-7}')")), /permission denied/);
  assert.equal((await asApi(HARBOR.id, tx => tx.query("SELECT restrict_cases('{T-7}')"))).rowCount, 0, 'another organization cannot reach it');
});

test('approval loads only the files the approver was shown', async () => {
  const shown = (await send(DRIFT, 'operator', 'shown.csv')).body, mapping = (await propose(shown.id)).body.mapping.id;
  const seen = (await get<{ items: ImportT[] }>('/imports', 'reviewer')).items[0]!.waiting; assert.deepEqual(seen, [{ id: shown.id, fileName: 'shown.csv' }]);
  const late = (await send(DRIFT.replaceAll('NL-20', 'NL-80'), 'operator', 'late.csv')).body;
  for (const ids of [seen.map(f => f.id), [shown.id, crypto.randomUUID()], [shown.id, late.id, crypto.randomUUID()]]) {
    const r = await approve(mapping, 'reviewer', ids); assert.deepEqual([r.status, r.reason, await decisions(r.correlationId)], [409, 'files_changed', ['mapping.approve deny files_changed']]);
  }
  assert.deepEqual([(await saved()).cases, (await t.owner.query('SELECT status FROM data_mapping')).rows], [0, [{ status: 'proposed' }]]);
  const now = (await get<ImportDetailT>(`/imports/${shown.id}`, 'reviewer')).waiting; assert.deepEqual(now.map(f => f.fileName), ['shown.csv', 'late.csv']);
  const done = await approve(mapping, 'reviewer', now.map(f => f.id).reverse()); assert.deepEqual(done.body.imports.map((i: ImportT) => [i.fileName, i.accepted, i.waiting]), [['shown.csv', 5, []], ['late.csv', 5, []]]);
});

test('at most 20 files wait for one mapping', async () => {
  for (let i = 0; i < 20; i++) assert.equal((await send(DRIFT)).status, 201);
  assert.deepEqual(await send(DRIFT).then(r => [r.status, r.reason]), [409, 'too_many_held']);
});

test('each role can do only what it may, and every refusal is recorded once', async () => {
  const held = (await send(DRIFT)).body.id, mapping = (await propose(held)).body.mapping.id;
  const WRITES = [['data.import', `${D}/imports`, { fileName: 'x.csv', csv: file(row(1)) }], ['mapping.propose', `${D}/imports/${held}/mapping`, { fields: DRIFT_FIELDS }], ['mapping.approve', `${D}/mappings/${mapping}/approve`, { importIds: [held] }]] as const;
  const READS = ['/imports', `/imports/${held}`, '/cases', '/reconciliation'], may: Record<string, string[]> = { operator: ['data.import', 'mapping.propose'], reviewer: ['mapping.approve'], admin: [], sponsor: [], auditor: [] };
  for (const path of READS) assert.equal((await t.call('', 'GET', D + path)).status, 401);
  for (const [, url, body] of WRITES) assert.equal((await t.call('', 'POST', url, body)).status, 401);
  for (const [role, allowed] of Object.entries(may)) {
    for (const path of READS) await get(path, role);
    for (const [action, url, body] of WRITES) if (!allowed.includes(action)) {
      const r = await t.call(cookies[role]!, 'POST', url, body);
      assert.deepEqual([r.status, r.reason, await decisions(r.correlationId)], [403, 'role_not_permitted', [`${action} deny role_not_permitted`]], `${role} ${action}`);
    }
  }
  assert.deepEqual(await saved(), { files: 1, cases: 0, mappings: 1 });
  const allowed = await send(file(row(1)));
  assert.deepEqual(await decisions(allowed.correlationId), ['data.import allow permitted']);
});

test('one organization cannot see, map, approve or load anything of another', async () => {
  const held = (await send(DRIFT)).body.id, mapping = (await propose(held)).body.mapping.id;
  await send(INTAKE);
  for (const [by, method, path, body, action] of [['harbor-operator', 'GET', `/imports/${held}`, undefined, 'data.read'], ['harbor-operator', 'POST', `/imports/${held}/mapping`, { fields: DRIFT_FIELDS }, 'mapping.propose'], ['harbor-reviewer', 'POST', `/mappings/${mapping}/approve`, { importIds: [held] }, 'mapping.approve']] as const) {
    const r = await t.call(cookies[by]!, method, D + path, body), none = await t.call(cookies[by]!, method, D + path.replace(/[0-9a-f-]{36}/, crypto.randomUUID()), body);
    for (const x of [r, none]) assert.deepEqual([x.status, x.reason, await decisions(x.correlationId)], [404, 'not_found', [`${action} deny not_found`]]);
  }
  assert.deepEqual([(await get<{ items: [] }>('/imports', 'harbor-auditor')).items, await allCases('harbor-auditor'), (await get<ReconciliationT>('/reconciliation', 'harbor-auditor')).cases.total], [[], [], 0]);
  // The same file in the other organization: only its own row is accepted, and Northline is unchanged.
  const theirs = await send(INTAKE, 'harbor-operator');
  assert.deepEqual([theirs.body.accepted, (await allCases('harbor-operator')).map(c => c.reference), (await allCases()).length], [1, ['HV-0001'], 100]);
  for (const table of ['data_source', 'data_mapping', 'import_batch', 'import_row']) {
    const seen = await asApi(HARBOR.id, async tx => (await tx.query(`SELECT DISTINCT tenant_id FROM ${table}`)).rows.map(r => r.tenant_id));
    assert.ok(seen.every(x => x === HARBOR.id), table);
  }
  await assert.rejects(asApi(HARBOR.id, tx => tx.query("INSERT INTO service_case (id, tenant_id, reference, category, summary) VALUES (gen_random_uuid(), $1, 'X', 'x', 'x')", [NORTHLINE.id])), /row-level security/);
});

test('while the platform is stopped nothing can be imported or approved, and reading still works', async () => {
  const held = (await send(DRIFT)).body.id, mapping = (await propose(held)).body.mapping.id, before = await saved();
  await t.owner.query('UPDATE platform_state SET stopped=true WHERE tenant_id=$1', [NORTHLINE.id]);
  try {
    for (const r of [await send(INTAKE), await propose(held), await approve(mapping)]) assert.deepEqual([r.status, r.reason, (await decisions(r.correlationId)).length], [403, 'platform_stopped', 1]);
    assert.deepEqual(await saved(), before); assert.equal((await get<ImportDetailT>(`/imports/${held}`)).status, 'held');
  } finally { await t.owner.query('UPDATE platform_state SET stopped=false WHERE tenant_id=$1', [NORTHLINE.id]); }
  assert.equal((await approve(mapping)).status, 200);
});

test('without a source or a policy nothing is imported', async () => {
  const { rows: [source] } = await t.owner.query('DELETE FROM data_source WHERE tenant_id=$1 RETURNING *', [NORTHLINE.id]);
  try { assert.deepEqual(await send(INTAKE).then(r => [r.status, r.reason]), [409, 'source_not_set_up']); } finally { await t.owner.query('INSERT INTO data_source VALUES ($1,$2)', [source.tenant_id, source.organization_code]); }
  await t.owner.query('UPDATE policy_version SET active=false WHERE tenant_id=$1', [NORTHLINE.id]);
  try { for (const r of [await send(INTAKE), await t.call(cookies.operator!, 'GET', `${D}/cases`)]) assert.deepEqual([r.status, r.reason], [403, 'policy_unavailable']); } finally { await t.owner.query('UPDATE policy_version SET active=true WHERE tenant_id=$1', [NORTHLINE.id]); }
  assert.deepEqual(await saved(), { files: 0, cases: 0, mappings: 0 });
});

test('events record what was loaded and by whose decision', async () => {
  await t.owner.query("DELETE FROM event WHERE envelope->>'type' ~ '^(source|mapping)'");
  await approve((await propose((await send(DRIFT)).body.id)).body.mapping.id);
  const events = (await t.owner.query("SELECT envelope->>'type' AS type, envelope->>'actorId' AS actor, envelope->'data' AS data FROM event WHERE envelope->>'type' ~ '^(source|mapping)' ORDER BY seq")).rows;
  assert.deepEqual(events.map(e => [e.type, e.actor]), [['source.held', id('operator')], ['mapping.proposed', id('operator')], ['mapping.approved', id('reviewer')], ['source.ingested', id('reviewer')]]);
  assert.deepEqual([events[3].data.accepted, events[3].data.mappingVersion, events[3].data.policyVersion], [5, 2, 1]);
});

test('an existing database gains the actions in a new policy version and keeps its cases', async () => {
  const client = await t.owner.connect(), read = (f: string) => readFileSync(new URL(`../../packages/persistence/migrations/${f}`, import.meta.url), 'utf8').replaceAll('search_path = public', 'search_path = older').replaceAll('ON SCHEMA public', 'ON SCHEMA older');
  // The policy as it was before and after this migration. Later modules' actions arrive with their own.
  const only = (names: RegExp) => Object.fromEntries(Object.entries(POLICY.allow).filter(([a]) => names.test(a)));
  const allow = only(/^(initiative|run|decision|membership|policy)\./), upgraded = { ...POLICY, allow: { ...allow, ...only(/^(data|mapping)\./) } };
  try {
    await client.query('BEGIN'); await client.query('CREATE SCHEMA older'); await client.query('SET LOCAL search_path = older');
    for (const f of ['001_foundation', '002_run_tasks_and_sessions', '003_sign_in_race', '004_people_and_stop', '005_returning_people', '006_policies']) await client.query(read(`${f}.sql`));
    for (const [org, rules] of [[NORTHLINE, { ...POLICY, allow }], [HARBOR, 'unreadable']] as const) {
      await client.query('INSERT INTO organization VALUES ($1,$2)', [org.id, org.name]);
      await client.query('INSERT INTO policy_version (tenant_id,version,rules,active) VALUES ($1,1,$2,true)', [org.id, JSON.stringify(rules)]);
    }
    await client.query("INSERT INTO service_case VALUES (gen_random_uuid(), $1, 'CASE-001', 'access', 'An older case')", [NORTHLINE.id]);
    await client.query(read('007_data.sql'));
    assert.deepEqual((await client.query('SELECT tenant_id, version, active, rules FROM policy_version ORDER BY tenant_id, version')).rows,
      [{ tenant_id: NORTHLINE.id, version: 1, active: false, rules: { ...POLICY, allow } }, { tenant_id: NORTHLINE.id, version: 2, active: true, rules: upgraded }, { tenant_id: HARBOR.id, version: 1, active: true, rules: 'unreadable' }]);
    assert.deepEqual((await client.query('SELECT reference, category, classification FROM service_case')).rows, [{ reference: 'CASE-001', category: 'access', classification: null }]);
  } finally { await client.query('ROLLBACK'); client.release(); }
});
