// Parties through the real API on a private database: bronze as received, silver cleaned, gold after matching, and a person for what the rules cannot settle.
import assert from 'node:assert/strict';
import test, { after, before, beforeEach } from 'node:test';
import { HARBOR, NORTHLINE } from '../../fixtures/seed.ts';
import { withTenant } from '../../packages/persistence/index.ts';
import { openTestApi } from '../../tests/support.ts';
import type { PartyGoldT, PartyImportDetailT, PartyImportT, PartyLayersT, PartyLineageT, PartyMatchT, PartySourceT } from './contract.ts';
import { ASK, cleanPhone, cleanPostcode, compare, judgeParty, MERGE, nameKey, nameSimilarity, type Clean } from './matching.ts';

const P = '/modules/data/parties', HEADER = 'external_id,name,email,phone,postcode,classification', COLUMNS = HEADER.split(',');
const file = (...rows: string[]) => [HEADER, ...rows].join('\n') + '\n', id = (role: string, org = NORTHLINE) => org.users.find(u => u.role === role)!.id;
let t: Awaited<ReturnType<typeof openTestApi>>, cookies: Record<string, string>;
const send = (source: string, csv: string, by = 'operator', fileName = `${source}.csv`) => t.call(cookies[by]!, 'POST', `${P}/imports`, { source, fileName, csv });
const load = async (source: string, ...rows: string[]) => { const r = await send(source, file(...rows)); assert.equal(r.status, 201, r.reason); return r.body as PartyImportT; };
const get = async <T>(path: string, by = 'reviewer') => { const r = await t.call(cookies[by]!, 'GET', `${P}${path}`); assert.equal(r.status, 200, r.reason); return r.body as T; };
const layers = (by?: string) => get<PartyLayersT>('/layers', by), matches = async (by?: string) => (await get<{ items: PartyMatchT[] }>('/matches', by)).items, gold = async (by?: string) => (await get<{ items: PartyGoldT[] }>('/gold', by)).items;
const decide = (matchId: string, accept: boolean, by = 'reviewer') => t.call(cookies[by]!, 'POST', `${P}/matches/${matchId}/decide`, { accept });
const clean = (...fields: string[]) => { const j = judgeParty(COLUMNS, fields); assert.ok('ok' in j, JSON.stringify(j)); return j.ok; };
const decisions = async (correlationId: unknown) => (await t.owner.query("SELECT action || ' ' || outcome || ' ' || reason_code AS d FROM policy_decision WHERE correlation_id=$1", [correlationId])).rows.map(r => r.d);
/** Every table that holds this text. */
async function where(text: string) {
  const tables = (await t.owner.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'")).rows.map(r => r.table_name as string), found: string[] = [];
  for (const n of tables) if ((await t.owner.query(`SELECT 1 FROM "${n}" x WHERE x::text ILIKE '%' || $1 || '%' LIMIT 1`, [text])).rowCount) found.push(n);
  return found.sort();
}

before(async () => {
  t = await openTestApi(); cookies = {};
  for (const role of ['admin', 'sponsor', 'reviewer', 'operator', 'auditor']) { cookies[role] = await t.as(role); cookies[`harbor-${role}`] = await t.as(role, HARBOR); }
});
after(() => t?.close());
beforeEach(() => t.owner.query('TRUNCATE party_merge, party_match, party_silver, party_bronze, party_gold, party_batch'));

test('a row is cleaned the same way every time, and a row that cannot be read says why without repeating itself', () => {
  assert.equal(nameKey('Altmann Feinmechanik GmbH'), 'altmann feinmechanik'); assert.equal(nameKey('  ALTMANN  FEINMECHANIK, G.m.b.H. '), 'altmann feinmechanik');
  assert.equal(nameKey('Fairway Markets, Inc.'), nameKey('FAIRWAY MARKETS LLC')); assert.equal(nameKey('Oak & Ivy Fine Foods Ltd'), 'oak and ivy fine foods'); assert.equal(nameKey('Café Zoë S.A.'), 'cafe zoe');
  assert.equal(nameKey('Inc.'), 'inc', 'a name that is only a legal form keeps it');
  assert.equal(cleanPhone('+1 (617) 555-0142'), '16175550142'); assert.equal(cleanPhone('0044 20 7946 0958'), '442079460958'); assert.equal(cleanPostcode(' b15 2tt '), 'B152TT');
  assert.deepEqual(clean(' C-1 ', '  Fairway   Markets, Inc. ', ' AP@Fairway.Example ', '(617) 555-0142', '02139-4301', 'internal'),
    { externalId: 'C-1', name: 'Fairway Markets, Inc.', nameKey: 'fairway markets', email: 'ap@fairway.example', phone: '6175550142', postcode: '021394301', classification: 'internal' } satisfies Clean);
  assert.deepEqual(clean('C-2', 'Odell', '', '', '', 'restricted'), { externalId: 'C-2', name: 'Odell', nameKey: 'odell', email: null, phone: null, postcode: null, classification: 'restricted' });
  const why = (...fields: string[]) => { const j = judgeParty(COLUMNS, fields); return 'ok' in j ? 'ok' : j.reason; };
  assert.deepEqual([why('', 'A', '', '', '', 'internal'), why('C-1', ' ', '', '', '', 'internal'), why('C-1', 'A', 'not an email', '', '', 'internal'), why('C-1', 'A', '', '12', '', 'internal'), why('C-1', 'A', '', '', '', 'secret'), why('C-1', 'A', '', '', '', ''), why('C-1', 'A')],
    ['missing_external_id', 'missing_name', 'invalid_email', 'invalid_phone', 'invalid_classification', 'invalid_classification', 'wrong_column_count']);
  // Without a label column every row is internal. With one, a row that is not called internal is sensitive even when it cannot be used.
  assert.equal(judgeParty(['external_id', 'name'], ['C-1', 'A']) && 'ok', 'ok'); assert.deepEqual(judgeParty(COLUMNS, ['C-9', '', '', '', '', 'secret']), { reason: 'invalid_classification', externalId: 'C-9', sensitive: true });

  // Likeness: the order of words and the legal form do not count, the same email or phone settles it, and the postcode moves a name that is close.
  assert.equal(nameSimilarity('odell marguerite', 'marguerite odell'), 1); assert.equal(nameSimilarity('fairway markets', 'northgate grocers'), 0);
  const a = clean('1', 'Odell Hardware Ltd', 'ap@odell.example', '(617) 555-0142', '10001', 'internal'), like = (name: string, email = '', phone = '', postcode = '10001') => { const v = compare(a, clean('2', name, email, phone, postcode, 'internal')); return [v.rule, v.decision, v.score]; };
  assert.deepEqual(like('Someone Else', 'AP@odell.example'), ['exact_email', 'merge', 1]); assert.deepEqual(like('Someone Else', '', '+1 617.555.0142'), ['exact_phone', 'merge', 1]);
  assert.deepEqual(like('ODELL HARDWARE, LIMITED'), ['name_postcode', 'merge', 1]); assert.deepEqual(like('ODELL HARDWARE, LIMITED', '', '', ''), ['name_postcode', 'ask', 0.9], 'the same name alone is not enough');
  assert.deepEqual(like('ODELL HARDWARE, LIMITED', '', '', '94105'), ['name_postcode', 'ask', 0.8]); assert.deepEqual(like('Odell Home Hardware'), ['name_postcode', 'ask', 0.831]); assert.deepEqual(like('Northgate Grocers').slice(0, 2), ['name_postcode', 'apart']);
  assert.ok(ASK < MERGE && MERGE < 1);
});

test('the same email or phone in two systems is one record, with the rule and the score on record', async () => {
  const crm = await load('crm', 'C-1,Fairway Markets Inc.,ap@fairway.example,(617) 555-0142,02139,internal', 'C-2,Northgate Grocers,,+1 312 555 0199,60601,internal', 'C-3,Odell Hardware Ltd,,,10001,internal');
  assert.deepEqual([crm.source, crm.rows, crm.accepted, crm.merged, crm.proposed, crm.importedBy], ['crm', 3, 3, 0, 0, 'Casey Lin']);
  const billing = await load('billing', 'B-1,FAIRWAY MKTS, AP@Fairway.example ,,,internal', 'B-2,Northgate Grocery Co-op,,312.555.0199,,internal', 'B-3,"ODELL HARDWARE, LIMITED",,,10001,internal', 'B-4,Kestrel Tooling,,,44101,internal');
  assert.deepEqual([billing.accepted, billing.merged, billing.proposed], [4, 3, 0]);
  const l = await layers(); assert.deepEqual([l.balanced, l.bronze.received, l.silver.rows, l.gold.records, l.gold.fromSeveral, l.matching.autoMerged, l.matching.byRule], [true, 7, 7, 4, 3, 3, { exact_email: 1, exact_phone: 1, name_postcode: 1 }]);
  // Backward: from the record to its rows, the rows as received, and their files.
  const fairway = (await gold()).find(g => g.name === 'Fairway Markets Inc.')!; assert.deepEqual([fairway.rows, fairway.sources, fairway.classification], [2, ['billing', 'crm'], 'internal']);
  const line = await get<PartyLineageT>(`/gold/${fairway.id}`), [first, second] = line.members;
  assert.deepEqual([first!.source, first!.externalId, first!.email, first!.phone, first!.nameKey, first!.joined, first!.file.row, first!.fileHash], ['crm', 'C-1', 'ap@fairway.example', '6175550142', 'fairway markets', null, 2, crm.fileHash]);
  assert.deepEqual([second!.source, second!.name, second!.email, second!.raw, second!.columns, second!.file.fileName, second!.importedBy], ['billing', 'FAIRWAY MKTS', 'ap@fairway.example', ['B-1', 'FAIRWAY MKTS', ' AP@Fairway.example ', '', '', 'internal'], COLUMNS, 'billing.csv', 'Casey Lin'], 'bronze is the row exactly as it came');
  assert.deepEqual(second!.joined, { rule: 'exact_email', score: 1, otherSilverId: first!.silverId, decidedBy: null });
  // Forward: from a file's row to its record.
  const detail = await get<PartyImportDetailT>(`/imports/${billing.id}`); assert.deepEqual(detail.outcomes.map(o => [o.row, o.outcome]), [[2, 'accepted'], [3, 'accepted'], [4, 'accepted'], [5, 'accepted']]); assert.deepEqual([detail.outcomes[0]!.goldId, detail.outcomes[0]!.silverId], [fairway.id, second!.silverId]);
  const sources = (await get<{ items: PartySourceT[] }>('/sources')).items; assert.deepEqual(sources.map(s => [s.source, s.files, s.received, s.silver, s.loads.map(f => f.fileName)]), [['billing', 1, 4, 4, ['billing.csv']], ['crm', 1, 3, 3, ['crm.csv']]]); assert.ok(Date.parse(sources[0]!.lastLoadedAt) > 0);
  const [event] = (await t.owner.query("SELECT envelope->'data' AS data, envelope->>'actorId' AS actor FROM event WHERE envelope->>'type' = 'party.ingested' ORDER BY seq DESC LIMIT 1")).rows;
  assert.deepEqual([event.actor, event.data.importId, event.data.source, event.data.accepted, event.data.merged, event.data.fileHash], [id('operator'), billing.id, 'billing', 4, 3, billing.fileHash]);
});

test('a pair the rules cannot settle waits for a person: accepting merges, and a rejection is remembered', async () => {
  await load('crm', 'C-1,Fairway Markets Inc.,,,02139,internal', 'C-3,Odell Hardware Ltd,,,10001,internal');
  const billing = await load('billing', 'B-1,Fairway Market,,,02139,internal', 'B-3,Odell Home Hardware,,,10001,internal'); assert.deepEqual([billing.merged, billing.proposed], [0, 2]);
  let l = await layers(); assert.deepEqual([l.gold.records, l.matching.waiting, l.matching.autoMerged], [4, 2, 0], 'nothing is merged before a person says so');
  const [fairway, odell] = await matches(); assert.deepEqual([fairway!.left.name, fairway!.right.name, fairway!.score, fairway!.reasons, fairway!.status, fairway!.rule, fairway!.proposedBy], ['Fairway Markets Inc.', 'Fairway Market', 0.859, { email: false, phone: false, name: 0.824, postcode: 'same' }, 'proposed', 'name_postcode', 'Casey Lin']);
  assert.deepEqual([odell!.left.externalId, odell!.right.externalId, odell!.right.file.row, odell!.score], ['C-3', 'B-3', 3, 0.831]);
  for (const by of ['operator', 'admin', 'sponsor', 'auditor']) assert.equal((await decide(fairway!.id, true, by)).reason, 'role_not_permitted', by);
  assert.equal((await t.call(cookies.reviewer!, 'POST', `${P}/matches/${fairway!.id}/decide`, {})).status, 422);

  const yes = await decide(fairway!.id, true); assert.equal(yes.status, 200, yes.reason); assert.deepEqual([yes.body.status, yes.body.decidedBy, yes.body.left.goldId], ['accepted', 'Jordan Blake', yes.body.right.goldId]);
  assert.deepEqual(await decisions(yes.correlationId), ['mapping.approve allow permitted']);
  const again = await decide(fairway!.id, false); assert.deepEqual([again.status, again.reason], [409, 'not_awaiting_decision']);
  const merged = await get<PartyLineageT>(`/gold/${fairway!.right.goldId}`); assert.equal(merged.id, fairway!.left.goldId, 'the record that was merged answers with the one it became'); assert.deepEqual(merged.members.map(m => m.externalId), ['C-1', 'B-1']);
  assert.deepEqual(merged.members[1]!.joined, { rule: 'accepted', score: 0.859, otherSilverId: fairway!.left.silverId, decidedBy: 'Jordan Blake' });

  const no = await decide(odell!.id, false); assert.equal(no.status, 200, no.reason); assert.equal(no.body.status, 'rejected');
  l = await layers(); assert.deepEqual([l.balanced, l.gold.records, l.matching], [true, 3, { autoMerged: 0, byRule: {}, acceptedByPerson: 1, waiting: 0, keptApart: 1 }]);
  // A third system writes the rejected name once more. It is the same as the billing row, and so near the other record again: nobody is asked a second time, and the two stay apart.
  const erp = await load('erp', 'E-3,ODELL HOME HARDWARE INC,,,10001,internal'); assert.deepEqual([erp.merged, erp.proposed], [1, 0]);
  const sent = await load('billing', 'B-1,Fairway Market,,,02139,internal', 'B-3,Odell Home Hardware,,,10001,internal'); assert.deepEqual([sent.accepted, sent.duplicates, sent.proposed], [0, 2, 0], 'the same file again adds nothing');
  l = await layers(); assert.deepEqual([l.balanced, l.gold.records, l.matching.waiting, l.matching.keptApart, l.matching.autoMerged], [true, 3, 0, 1, 1]);
  const events = (await t.owner.query("SELECT envelope->>'type' AS type, envelope->>'actorId' AS actor, envelope->'data'->>'matchId' AS match FROM event WHERE envelope->>'type' LIKE 'party.match%' ORDER BY seq")).rows;
  assert.deepEqual(events.map(e => [e.type, e.actor, e.match]), [['party.match_accepted', id('reviewer'), fairway!.id], ['party.match_rejected', id('reviewer'), odell!.id]]);
});

test('whoever imported a row cannot decide on it, also as a reviewer', async () => {
  await load('crm', 'C-1,Fairway Markets Inc.,,,02139,internal'); await load('billing', 'B-1,Fairway Market,,,02139,internal');
  const [m] = await matches(); assert.equal(m!.proposedById, id('operator'));
  // The person who imported becomes a reviewer. The role would now permit it; the person is still the same.
  await t.owner.query("UPDATE membership SET role = 'reviewer' WHERE user_id = $1", [id('operator')]);
  try {
    cookies.promoted = await t.as('operator'); const own = await decide(m!.id, true, 'promoted'); assert.deepEqual([own.status, own.reason], [403, 'separation_of_duties']); assert.deepEqual(await decisions(own.correlationId), ['mapping.approve deny separation_of_duties']);
  } finally { await t.owner.query("UPDATE membership SET role = 'operator' WHERE user_id = $1", [id('operator')]); cookies.operator = await t.as('operator'); }
  // Also for the row that was there first: its importer may not decide either, whoever raised the question.
  await t.owner.query('UPDATE party_match SET proposed_by = $1', [id('sponsor')]); await t.owner.query("UPDATE party_batch SET imported_by = $1 WHERE source = 'crm'", [id('reviewer')]);
  assert.equal((await decide(m!.id, false)).reason, 'separation_of_duties');
  assert.equal((await matches())[0]!.status, 'proposed'); assert.equal((await layers()).gold.records, 2);
  // The database refuses it as well.
  await assert.rejects(t.owner.query("UPDATE party_match SET status = 'accepted', decided_by = proposed_by, decided_at = now()"), /violates check constraint/);
});

test('every row that arrives is accounted for: cleaned, sent twice or set aside with a reason', async () => {
  const first = await load('crm', 'C-1,Fairway Markets Inc.,ap@fairway.example,,02139,internal', 'C-1,Fairway Markets Inc.,ap@fairway.example,,02139,internal', 'C-2,,x@y.example,,,internal', 'C-3,Odell Hardware,not-an-address,,,internal',
    'C-4,Kestrel Tooling,,,,secret', 'C-5,Too,few', 'C-1,Fairway Markets of Boston,ap@fairway.example,,02139,internal', 'C-6,Northgate Grocers,,,60601,internal');
  assert.deepEqual([first.rows, first.accepted, first.duplicates, first.quarantined], [8, 2, 1, 5]);
  const detail = await get<PartyImportDetailT>(`/imports/${first.id}`); assert.deepEqual(detail.outcomes.map(o => [o.row, o.outcome, o.reason]), [[2, 'accepted', null], [3, 'duplicate', null], [4, 'quarantined', 'missing_name'], [5, 'quarantined', 'invalid_email'],
    [6, 'quarantined', 'invalid_classification'], [7, 'quarantined', 'wrong_column_count'], [8, 'quarantined', 'conflicting_record'], [9, 'accepted', null]]);
  assert.equal(detail.outcomes[1]!.goldId, detail.outcomes[0]!.goldId, 'a row sent twice points to the record it repeats'); assert.equal(detail.outcomes[2]!.goldId, null);
  await load('billing', 'B-1,FAIRWAY MARKETS INC,,,02139,internal', 'B-9,,,,,internal');
  const l = await layers(), b = l.bronze; assert.deepEqual([l.balanced, b.files, b.received, b.accepted, b.duplicates, b.quarantined, l.silver.rows, l.gold.records], [true, 2, 10, 3, 1, 6, 3, 2]);
  assert.equal(b.received, l.silver.rows + b.quarantined + b.duplicates); assert.deepEqual(l.reasons, { conflicting_record: 1, invalid_classification: 1, invalid_email: 1, missing_name: 2, wrong_column_count: 1 });
  for (const s of l.sources) assert.equal(s.received, s.silver + s.quarantined + s.duplicates, s.source);
  assert.equal((await t.owner.query('SELECT count(*)::int AS n FROM party_bronze')).rows[0].n, 10); assert.deepEqual((await t.owner.query("SELECT raw FROM party_bronze WHERE reason = 'wrong_column_count'")).rows[0].raw, ['C-5', 'Too', 'few']);
  // A file that cannot be read reliably is refused whole, and nothing of it is saved.
  for (const bad of ['name,email\nA,b@c.example\n', 'external_id,name\n', 'external_id,name,name\n1,A,B\n', 'external_id,name\n1,"A\n']) { const r = await send('crm', bad); assert.deepEqual([r.status, r.reason], [422, 'invalid_csv']); }
  for (const source of ['CRM', 'c', 'crm system', '']) assert.equal((await send(source, file('C-1,A,,,,internal'))).status, 422, source);
  for (const by of ['admin', 'sponsor', 'reviewer', 'auditor']) assert.equal((await send('crm', file('C-7,A,,,,internal'), by)).reason, 'role_not_permitted', by);
  assert.equal((await layers()).bronze.received, 10); assert.equal((await t.call('', 'GET', `${P}/layers`)).status, 401);
});

test('a restricted row keeps its label up to the record, and its text is in no answer, event or decision', async () => {
  const secret = 'Zebulon Quarrington', mail = 'zq@private.example';
  const crm = await load('crm', `C-1,${secret},${mail},(617) 555-0142,02139,restricted`, 'C-2,Northgate Grocers,,,60601,internal', 'C-3,Odell Hardware,od@odell.example,,10001,internal');
  // Another system has the same person and does not call them restricted. A third has a name that is only close.
  const billing = await load('billing', `B-1,QUARRINGTON ZEBULON,${mail},,,internal`, 'B-2,Zebulon Quarington,,,02139,internal');
  let l = await layers(); assert.deepEqual([l.silver.restricted, l.gold.restricted, l.gold.records, l.matching.waiting], [1, 1, 4, 1]);
  const record = (await gold()).find(g => g.classification === 'restricted')!; assert.deepEqual([record.name, record.rows, record.sources], [null, 2, ['billing', 'crm']]);
  const line = await get<PartyLineageT>(`/gold/${record.id}`); assert.deepEqual(line.members.map(m => [m.externalId, m.classification, m.name, m.email, m.phone, m.postcode, m.raw, m.nameKey]), [['C-1', 'restricted', null, null, null, null, null, null], ['B-1', 'restricted', null, null, null, null, null, null]], 'a row of a restricted record shows no text, whatever its own label');
  const [m] = await matches(); assert.deepEqual([m!.left.classification, m!.left.name, m!.left.externalId, m!.right.name, m!.reasons.postcode], ['restricted', null, 'C-1', 'Zebulon Quarington', 'same'], 'a person decides from the score and the reasons');
  const yes = await decide(m!.id, true); assert.equal(yes.status, 200, yes.reason); assert.deepEqual([yes.body.right.classification, yes.body.right.name], ['restricted', null], 'the record that joined a restricted one is restricted from then on');
  l = await layers(); assert.deepEqual([l.gold.restricted, l.gold.records, l.balanced], [1, 3, true]); assert.equal((await gold()).find(g => g.classification === 'restricted')!.rows, 3);
  // A later row calls a party restricted that was internal. The row conflicts and is set aside, and the label still goes up. So does one with a label nobody knows.
  const later = await load('crm', 'C-2,Northgate Grocers,,,60601,restricted', 'C-3,,,,,secret'); assert.deepEqual([later.accepted, later.quarantined], [0, 2]);
  l = await layers(); assert.deepEqual([l.silver.restricted, l.gold.restricted], [3, 3]); assert.ok((await gold()).every(g => g.name === null));
  await assert.rejects(t.owner.query("UPDATE party_gold SET classification = 'internal'"), /stays restricted/); await assert.rejects(t.owner.query("UPDATE party_silver SET classification = 'internal'"), /stays restricted/);
  for (const text of [secret, 'Quarington', mail, '6175550142']) assert.deepEqual((await where(text)).filter(n => !['party_batch', 'party_bronze', 'party_silver'].includes(n)), [], text);
  const said = JSON.stringify([crm, billing, later, await matches(), await gold(), await get(`/imports/${crm.id}`), (await get<{ items: object[] }>('/sources')).items, (await t.owner.query('SELECT envelope FROM event')).rows, (await t.owner.query('SELECT * FROM policy_decision')).rows]).toLowerCase();
  for (const text of ['zebulon', 'quarrington', 'quarington', mail, '555-0142', '6175550142', 'northgate']) assert.ok(!said.includes(text), text);
  const [event] = (await t.owner.query("SELECT envelope->'data' AS data FROM event WHERE envelope->>'type' = 'party.ingested' AND envelope->'data'->>'importId' = $1", [crm.id])).rows; assert.deepEqual(event.data.restrictedRecords, [record.id]);
});

test('another organization sees nothing of it and can decide nothing', async () => {
  const crm = await load('crm', 'C-1,Fairway Markets Inc.,,,02139,internal'); await load('billing', 'B-1,Fairway Market,,,02139,internal');
  const [m] = await matches(), [g] = await gold();
  const theirs = await layers('harbor-reviewer'); assert.deepEqual([theirs.bronze.received, theirs.silver.rows, theirs.gold.records, theirs.matching.waiting, theirs.sources, theirs.balanced], [0, 0, 0, 0, [], true]);
  assert.deepEqual([await matches('harbor-reviewer'), await gold('harbor-auditor'), (await get<{ items: object[] }>('/sources', 'harbor-operator')).items], [[], [], []]);
  for (const path of [`/gold/${g!.id}`, `/imports/${crm.id}`]) assert.equal((await t.call(cookies['harbor-reviewer']!, 'GET', `${P}${path}`)).status, 404, path);
  const no = await decide(m!.id, true, 'harbor-reviewer'); assert.deepEqual([no.status, no.reason], [404, 'not_found']); assert.equal((await matches())[0]!.status, 'proposed');
  // Their own import of the same name meets nothing of ours.
  const own = await t.call(cookies['harbor-operator']!, 'POST', `${P}/imports`, { source: 'crm', fileName: 'crm.csv', csv: file('C-1,Fairway Markets Inc.,,,02139,internal') }); assert.deepEqual([own.status, own.body.accepted, own.body.merged, own.body.proposed], [201, 1, 0, 0]);
  assert.equal((await layers('harbor-reviewer')).gold.records, 1); assert.equal((await layers()).gold.records, 2);
  // The database keeps them apart too, for the API's own role.
  assert.equal((await withTenant(t.pool, HARBOR.id, tx => tx.query('SELECT count(*)::int AS n FROM party_silver'))).rows[0].n, 1);
  await assert.rejects(withTenant(t.pool, HARBOR.id, tx => tx.query('INSERT INTO party_gold (id, tenant_id, classification) VALUES (gen_random_uuid(), $1, $2)', [NORTHLINE.id, 'internal'])), /row-level security/);
});

test('the worker can write to no party table and reads only cleaned rows and counts, and the API cannot take a row away', async () => {
  await load('crm', 'C-1,Fairway Markets Inc.,,,02139,internal');
  for (const table of ['party_batch', 'party_bronze', 'party_silver', 'party_gold', 'party_match', 'party_merge']) {
    for (const sql of [`INSERT INTO ${table} DEFAULT VALUES`, `DELETE FROM ${table}`, `UPDATE ${table} SET tenant_id = tenant_id`]) await assert.rejects(withTenant(t.workerPool, NORTHLINE.id, tx => tx.query(sql)), /permission denied/, sql);
    await assert.rejects(withTenant(t.pool, NORTHLINE.id, tx => tx.query(`DELETE FROM ${table}`)), /permission denied/, table);
  }
  // Since migration 044 an agent's task reads the cleaned rows of a pair, and a brief counts rows. A file, a row as it arrived, and who decided what stay closed to the worker.
  for (const sql of ['SELECT 1 FROM party_batch', 'SELECT raw FROM party_bronze', 'SELECT bronze_id FROM party_silver', 'SELECT decided_by FROM party_match', 'SELECT reasons FROM party_match', 'SELECT score FROM party_merge']) await assert.rejects(withTenant(t.workerPool, NORTHLINE.id, tx => tx.query(sql)), /permission denied/, sql);
  assert.deepEqual((await withTenant(t.workerPool, NORTHLINE.id, tx => tx.query('SELECT name, classification FROM party_silver'))).rows, [{ name: 'Fairway Markets Inc.', classification: 'internal' }]);
  assert.equal((await withTenant(t.workerPool, HARBOR.id, tx => tx.query('SELECT 1 FROM party_silver'))).rowCount, 0, 'and only its own organization\'s');
  for (const sql of ["UPDATE party_bronze SET raw = '[]'", "UPDATE party_silver SET name = 'x'", "UPDATE party_batch SET content = 'x'", 'UPDATE party_merge SET score = 1']) await assert.rejects(withTenant(t.pool, NORTHLINE.id, tx => tx.query(sql)), /permission denied/, sql);
});
