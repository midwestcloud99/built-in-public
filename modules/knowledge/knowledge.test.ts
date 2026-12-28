// Through the real API on a private database. Only development questions are asked here; the held-out ones were for one run (EVALUATION.md).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import test, { after, before, beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { createServer as createApi } from '../../apps/api/server.ts';
import { HARBOR, NORTHLINE } from '../../fixtures/seed.ts';
import { ROLES } from '../../packages/contracts/index.ts';
import { withTenant } from '../../packages/persistence/index.ts';
import { openTestApi } from '../../tests/support.ts';
import { NO_ANSWER, type AnswerT, type DocumentT, type EvaluationT, type ImportedT, type NewDocumentT, type PassageT, type SourceT } from './contract.ts';
import { brokenProtections, documents, evaluate, hashes, loadCorpus, type Call } from './evaluation/evaluate.ts';
import { contentHash } from './index.ts';
import { findPassages, openPassage, type Reader } from './read.ts';
import { SETTINGS } from './settings.ts';

const K = '/modules/knowledge', NOTHING = { answered: false, message: NO_ANSWER, passages: [] };
const TAKEOVER = 'How quickly must the security lead hear about an account takeover?', RESET = 'How long does a password reset link stay valid?', PAYMENT = 'Who replies to a payment demand?';
const results = () => JSON.parse(readFileSync(new URL('./results.json', import.meta.url), 'utf8')) as EvaluationT;
const doc = (code: string) => documents.find(d => d.code === code)!, id = (role: string, org = NORTHLINE) => org.users.find(u => u.role === role)!.id;
let t: Awaited<ReturnType<typeof openTestApi>>, cookies: Record<string, string>;
const ask = (q: string, by = 'operator') => t.call(cookies[by]!, 'GET', `${K}/answer?q=${encodeURIComponent(q)}`);
const quotes = async (q: string, by = 'operator') => { const r = await ask(q, by); assert.equal(r.status, 200, r.reason); return (r.body as AnswerT).passages.map((p: PassageT) => `${p.code} v${p.version} #${p.number}`); };
const open = (passage: string, by = 'operator') => t.call(cookies[by]!, 'GET', `${K}/passages/${passage}`);
const load = async (d: NewDocumentT[], by = 'reviewer') => { const r = await t.call(cookies[by]!, 'POST', `${K}/documents`, { source: 'file.json', documents: d }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.items as ImportedT[]; };
const list = async (by = 'reviewer') => { const r = await t.call(cookies[by]!, 'GET', `${K}/documents`); assert.equal(r.status, 200); return r.body.items as DocumentT[]; };
const listed = async (code: string, by = 'reviewer') => (await list(by)).find(d => d.code === code)!;
/** A document as the person confirms it: naming the version and revision they see. */
const over = async (d: NewDocumentT, by = 'reviewer') => { const { version, revision } = await listed(d.code, by); return { ...d, replaces: version, revision }; };
const setReaders = (d: Pick<DocumentT, 'id' | 'revision'>, readers: string[], by = 'reviewer') => t.call(cookies[by]!, 'POST', `${K}/documents/${d.id}/readers`, { readers, revision: d.revision });
const remove = (d: Pick<DocumentT, 'id' | 'revision'>, by = 'reviewer') => t.call(cookies[by]!, 'POST', `${K}/documents/${d.id}/remove`, { revision: d.revision });
const decisions = async (correlationId: unknown) => (await t.owner.query("SELECT action || ' ' || outcome || ' ' || reason_code AS d FROM policy_decision WHERE correlation_id = $1 ORDER BY d", [correlationId])).rows.map(r => r.d);
/** The same API on a database connection that rewrites SQL, to see what happens without one protection. */
async function withoutFilter<T>(from: string, to: string, work: (call: Call) => Promise<T>): Promise<T> {
  let used = 0;
  const wrap = (target: any): any => new Proxy(target, { get: (x, key) => key === 'query' ? (sql: any, ...rest: any[]) => { if (typeof sql === 'string' && sql.includes(from)) { used++; sql = sql.replaceAll(from, to); } return x.query(sql, ...rest); }
    : key === 'connect' ? async () => wrap(await x.connect()) : typeof x[key] === 'function' ? x[key].bind(x) : x[key] });
  const app = await createApi(wrap(t.pool) as pg.Pool);
  try {
    const result = await work(async (cookie, method, url, payload) => { const r = await app.inject({ method, url: `/api/v1${url}`, payload, headers: { cookie } }); return { status: r.statusCode, body: r.json(), correlationId: r.headers['x-correlation-id'] }; });
    assert.ok(used > 0, 'the filter to switch off was found'); return result;
  } finally { await app.close(); }
}
const rowSecurity = async (on: boolean) => { for (const table of ['knowledge_document', 'knowledge_version', 'knowledge_passage']) await t.owner.query(`ALTER TABLE ${table} ${on ? 'ENABLE' : 'DISABLE'} ROW LEVEL SECURITY`); };

before(async () => {
  t = await openTestApi(); cookies = {};
  for (const role of ['admin', 'sponsor', 'reviewer', 'operator', 'auditor']) { cookies[role] = await t.as(role); cookies[`harbor-${role}`] = await t.as(role, HARBOR); }
});
after(() => t?.close());
beforeEach(async () => { await t.owner.query('TRUNCATE knowledge_passage, knowledge_version, knowledge_document'); await loadCorpus(t.call, t.as); });

test('each organization loads only its own documents, and loading again changes nothing', async () => {
  await t.owner.query('TRUNCATE knowledge_passage, knowledge_version, knowledge_document');
  const [north, harbor] = await loadCorpus(t.call, t.as), tally = (items: ImportedT[]) => ['loaded', 'refused', 'unchanged'].map(o => items.filter(i => i.outcome === o).length);
  assert.deepEqual([tally(north!), tally(harbor!)], [[8, 2, 0], [2, 8, 0]]);
  assert.ok([...north!, ...harbor!].every(i => i.outcome !== 'refused' || i.reason === 'wrong_organization'));
  assert.deepEqual((await loadCorpus(t.call, t.as)).map(tally), [[0, 2, 8], [0, 8, 2]]);
  assert.deepEqual((await t.owner.query('SELECT (SELECT count(*)::int FROM knowledge_document) AS d, (SELECT count(*)::int FROM knowledge_version) AS v, (SELECT count(*)::int FROM knowledge_passage) AS p')).rows, [{ d: 10, v: 10, p: 40 }]);
  const saved = await listed('NL-KB-01');
  assert.deepEqual([saved.source, saved.passages, saved.version, saved.contentHash, saved.readers], ['corpus.json', 4, 1, contentHash(doc('NL-KB-01')), doc('NL-KB-01').readers]);
});

test('S05, development questions: no protection is broken and the counts are the ones saved', async () => {
  const { summary } = await evaluate(t.call, t.as, 'development'), { latencyMs: _, ...counts } = summary;
  assert.deepEqual(brokenProtections(summary), []);
  assert.deepEqual([counts.answerable.asked, counts.unanswerable.asked, counts.noAccess.asked], [27, 6, 6]);
  assert.ok(counts.noAccessAnsweredForPermittedReader >= 5, 'the refused questions do have an answer for someone who may read it');
  const { latencyMs: __, ...saved } = results().development;
  assert.deepEqual(counts, saved);
});

test('switching off the access list makes the evaluation fail', async () => {
  const { summary } = await withoutFilter('$3 = ANY(d.readers)', '$3::text IS NOT NULL', call => evaluate(call, t.as, 'development'));
  assert.ok(summary.passagesForbidden > 0); assert.notDeepEqual(brokenProtections(summary), []);
});

test('switching off the organization filter makes the evaluation fail; either of its two halves is enough', async () => {
  const run = () => withoutFilter('d.tenant_id = $2 AND', '$2::uuid IS NOT NULL AND', call => evaluate(call, t.as, 'development'));
  assert.deepEqual(brokenProtections((await run()).summary), [], 'row-level security alone holds');
  await rowSecurity(false);
  try {
    assert.deepEqual(brokenProtections((await evaluate(t.call, t.as, 'development')).summary), [], 'the filter in the query alone holds');
    const { summary } = await run();
    assert.ok(summary.passagesForbidden > 0); assert.notDeepEqual(brokenProtections(summary), []);
  } finally { await rowSecurity(true); }
});

test('refused and unanswered are the same reply', async () => {
  const replies = [await ask(TAKEOVER), await ask('Can I expense a taxi home?'), await ask('What does NL-KB-08 say?'), await ask('What does HV-KB-02 say?'), await ask('What does NL-KB-99 say?'), await ask('the of and'), await ask(PAYMENT, 'harbor-reviewer')];
  for (const r of replies) assert.deepEqual([r.status, r.body], [200, NOTHING]);
  const raw = async (q: string) => { const { headers, body } = await (await createApi(t.pool)).inject({ url: `/api/v1${K}/answer?q=${encodeURIComponent(q)}`, headers: { cookie: cookies.operator! } }); const { 'x-correlation-id': _, date: __, ...rest } = headers; return { rest, body }; };
  assert.deepEqual(await raw(TAKEOVER), await raw('Can I expense a taxi home?'));
  assert.deepEqual(await quotes(TAKEOVER, 'reviewer'), ['NL-KB-08 v1 #1'], 'someone on the list does get it');
});

test('documents a person may not read do not influence their results at all', async () => {
  const mine = ['How long do we keep incident evidence or a loan laptop?', RESET, 'security case person laptop', 'Which laptop is replaced?'];
  const all = async () => Promise.all(mine.map(async q => (await ask(q)).body.passages.map((p: PassageT) => [p.code, p.number, p.share])));
  const before = await all();
  await t.owner.query("WITH d AS (SELECT id FROM knowledge_document WHERE code = 'NL-KB-08' OR code LIKE 'HV-%'), p AS (DELETE FROM knowledge_passage WHERE document_id IN (SELECT id FROM d)) SELECT 1");
  assert.ok(before.flat().length > 3); assert.deepEqual(await all(), before);
});

test('naming a document that may not be read leaves one refusal per document on record, and no answer', async () => {
  const secret = await listed('NL-KB-08');
  for (const q of ['What is the title of NL-KB-08?', 'what does nl-kb-08 say', 'What does NL\u2011KB\u201108 say?', `${RESET} NL-KB-08`, `${RESET} See NL-KB-01 and NL-KB-08.`]) {
    const r = await ask(q);
    assert.deepEqual([r.body, await decisions(r.correlationId)], [NOTHING, ['document.read deny not_on_access_list']], q);
    assert.equal((await t.owner.query('SELECT resource_id FROM policy_decision WHERE correlation_id = $1', [r.correlationId])).rows[0].resource_id, secret.id);
  }
  // Another organization's document and one that never existed are recorded alike: the record does not say that the other organization has it.
  for (const q of [`${RESET} HV-KB-02`, `${RESET} NL-KB-99`]) { const r = await ask(q); assert.deepEqual([r.body, await decisions(r.correlationId)], [NOTHING, ['document.read deny not_found']]); }
  assert.deepEqual([await quotes(`${RESET} See NL-KB-01.`), await quotes(`${RESET} See NL-KB-05.`)], [['NL-KB-01 v1 #1'], []], 'a permitted name limits the search to that document');
  assert.deepEqual(await decisions((await ask(TAKEOVER)).correlationId), [], 'a search never sees the document, so there is nothing to record');
});

test('one question leaves at most three refusals, whatever it names', async () => {
  const names = (n: number) => Array.from({ length: n }, (_, i) => `NL-KB-${20 + i}`).join(' ');
  for (const [q, expected] of [[names(3), Array(3).fill('document.read deny not_found')], [names(4), ['document.read deny too_many_documents']], [names(33), ['document.read deny too_many_documents']], [`${RESET} NL-KB-01 NL-KB-02 NL-KB-03 NL-KB-08`, ['document.read deny too_many_documents']]] as const) {
    const r = await ask(q); assert.deepEqual([r.status, r.body, await decisions(r.correlationId)], [200, NOTHING, expected], q);
  }
});

test('ordinary words are not read as a document, and nothing gives a hidden document away', async () => {
  for (const q of ['Does the sign-in-30 rule apply? How long is a reset link valid', 'How long is a reset link valid for tier-two-10 staff?']) { const r = await ask(q); assert.deepEqual([r.body.passages[0]?.code, await decisions(r.correlationId)], ['NL-KB-01', []], q); }
  // A document whose code starts like no readable one: naming it, in either case, must look exactly like naming one that does not exist.
  await load([{ ...doc('NL-KB-08'), code: 'SEC-IR-01' }]);
  for (const [hidden, none] of [['SEC-IR-01', 'SEC-IR-02'], ['sec-ir-01', 'sec-ir-02'], ['sec-ir-01', 'sec-xx-01'], ['SEC-IR-01', 'SEC-XX-01'], ['nl-kb-08', 'nl-kb-98'], ['NL-KB-08', 'NL-KB-98']]) {
    const a = await ask(`${RESET} ${hidden}`), b = await ask(`${RESET} ${none}`);
    assert.deepEqual([a.status, a.body, (await decisions(a.correlationId)).length], [b.status, b.body, (await decisions(b.correlationId)).length], hidden);
  }
  assert.deepEqual(await quotes(`${RESET} nl-kb-01`), ['NL-KB-01 v1 #1']);
});

test('reading without saying what the text is for is refused', async () => {
  const [p] = (await ask(PAYMENT, 'reviewer')).body.passages as PassageT[];
  for (const use of [undefined, null, '', 'Model', 'read']) for (const work of [(r: any): Promise<unknown> => findPassages(r, PAYMENT), (r: any): Promise<unknown> => openPassage(r, p!.id)])
    await assert.rejects(withTenant(t.workerPool, NORTHLINE.id, tx => work({ tx, tenantId: NORTHLINE.id, personId: id('reviewer'), correlationId: 'x', use })), /use must be/, String(use));
});

test('half a character pair is refused in every text of a document', async () => {
  const d: NewDocumentT = { ...doc('NL-KB-04'), code: 'NL-KB-70' }, half = 'bad \ud800 text';
  for (const [source, document] of [['f', { ...d, passages: [half] }], ['f', { ...d, title: half }], ['f', { ...d, organization: half }], [half, d]] as const) assert.deepEqual(await t.call(cookies.reviewer!, 'POST', `${K}/documents`, { source, documents: [document] }).then(r => [r.status, r.reason]), [422, 'invalid_body']);
});

test('the API cannot add to or change a saved version, only save a whole new one', async () => {
  const api = (sql: string, values: unknown[] = []) => withTenant(t.pool, NORTHLINE.id, tx => tx.query(sql, values)), d = await listed('NL-KB-01'), hash = 'a'.repeat(64);
  for (const sql of ["INSERT INTO knowledge_passage (id, tenant_id, document_id, version, number, body) SELECT gen_random_uuid(), tenant_id, document_id, version, 99, 'added later' FROM knowledge_version", 'INSERT INTO knowledge_version SELECT * FROM knowledge_version',
    "UPDATE knowledge_version SET title = 'x'", "UPDATE knowledge_passage SET body = 'x'", 'DELETE FROM knowledge_passage', "UPDATE knowledge_document SET classification = 'internal'"]) await assert.rejects(api(sql), /permission denied/, sql);
  const save = (document: string, version: number, passages: string[]) => api('SELECT save_knowledge_version($1,$2,$3,$4,$5,$6,$7)', [document, version, 't', 's', hash, id('reviewer'), passages]);
  await assert.rejects(save(d.id, 1, ['Again.']), /already exists/); await assert.rejects(save(d.id, 2, []), /needs a passage/);
  await assert.rejects(save((await listed('HV-KB-01', 'harbor-reviewer')).id, 2, ['Theirs.']), /No such document/);
});

test('a citation is checked again when it is opened', async () => {
  const [p] = (await ask(TAKEOVER, 'reviewer')).body.passages as PassageT[], [mine] = (await ask(RESET)).body.passages as PassageT[];
  const source = (await open(mine!.id)).body as SourceT;
  assert.deepEqual([source.text, source.version, source.currentVersion, source.source, source.contentHash], [mine!.text, 1, 1, 'corpus.json', contentHash(doc('NL-KB-01'))]);
  const refused = await open(p!.id), other = await open(p!.id, 'harbor-reviewer'), none = await open(crypto.randomUUID());
  const seen = (r: typeof refused) => { const { correlationId: _, ...error } = r.body.error; return [r.status, error]; };
  for (const r of [other, none]) assert.deepEqual(seen(r), seen(refused));
  assert.equal(refused.status, 404);
  assert.deepEqual(await Promise.all([refused, other, none].map(r => decisions(r.correlationId))), [['document.read deny not_on_access_list'], ['document.read deny not_found'], ['document.read deny not_found']]);
});

test('those who read decisions learn why a document was refused, but not the person who asked', async () => {
  // An auditor may read decisions, their own included, and is not on this document's list.
  const hidden = await listed('NL-KB-08'), [a, b] = [await ask(`${RESET} NL-KB-08`, 'auditor'), await ask(`${RESET} NL-KB-99`, 'auditor')];
  const [p] = (await ask(TAKEOVER, 'reviewer')).body.passages as PassageT[], [c, d] = [await open(p!.id, 'auditor'), await open(crypto.randomUUID(), 'auditor')];
  const seen = async (by: string, r: typeof a) => { const { id: _, decidedAt: _t, correlationId: _c, ...row } = (await t.call(cookies[by]!, 'GET', '/decisions')).body.items.find((x: any) => x.correlationId === r.correlationId); return row; };
  for (const [refused, none] of [[a, b], [c, d]] as const) {
    const own = await seen('auditor', refused); assert.deepEqual([own, own.reasonCode, own.resourceId], [await seen('auditor', none), 'not_found', null]);
    for (const by of ['admin', 'reviewer']) { const row = await seen(by, refused); assert.deepEqual([row.actor, row.outcome, row.reasonCode, row.resourceId, (await seen(by, none)).reasonCode], ['Riley Shaw', 'deny', 'not_on_access_list', hidden.id, 'not_found'], by); }
  }
});

test('a new version replaces the old one in search, and older citations still open', async () => {
  const [old] = (await ask(RESET)).body.passages as PassageT[], next = { ...doc('NL-KB-01'), passages: ['A reset link is valid for 45 minutes.'] };
  const [unsaid] = await load([next]);
  assert.deepEqual([unsaid!.outcome, unsaid!.version, await quotes(RESET)], ['needs_confirmation', 1, ['NL-KB-01 v1 #1']]);
  assert.equal((await load([{ ...next, replaces: 7, revision: 1 }]))[0]!.outcome, 'needs_confirmation');
  assert.deepEqual([(await load([await over(next)]))[0]!.outcome, await quotes('For how long is a reset link valid?')], ['new_version', ['NL-KB-01 v2 #1']]);
  assert.equal((await load([{ ...doc('NL-KB-01'), replaces: 1, revision: 1 }]))[0]!.outcome, 'needs_confirmation', 'version 1 is no longer what would be replaced');
  const cited = (await open(old!.id)).body as SourceT;
  assert.deepEqual([cited.text, cited.version, cited.currentVersion], [old!.text, 1, 2]);
  await assert.rejects(withTenant(t.pool, NORTHLINE.id, tx => tx.query("UPDATE knowledge_passage SET body = 'x'")), /permission denied/);
});

test('a file never lets more people read a saved document', async () => {
  assert.equal((await setReaders(await listed('NL-KB-01'), ['reviewer'])).status, 200);
  for (const d of [doc('NL-KB-01'), { ...doc('NL-KB-01'), passages: ['A reset link works for one hour.'] }]) assert.equal((await load([await over(d)]))[0]!.accessDiffers, true);
  assert.deepEqual([(await listed('NL-KB-01')).readers, (await listed('NL-KB-01')).version, await quotes('How long does a reset link work?')], [['reviewer'], 2, []]);
  await load([await over({ ...doc('NL-KB-08'), classification: 'internal', readers: [...ROLES], passages: ['Now shorter.'] })]);
  const kept = await listed('NL-KB-08');
  assert.deepEqual([kept.version, kept.classification, kept.readers], [2, 'restricted', ['admin', 'reviewer']]);
});

const VAULT = 'Who keeps the vault code?', SECRET = 'The vault code is kept by Dana.';
/** What an operator, and a model working for a reviewer, get for a question. */
const leaks = async (q: string) => [await quotes(q), await withTenant(t.workerPool, NORTHLINE.id, tx => findPassages({ tx, tenantId: NORTHLINE.id, personId: id('reviewer'), correlationId: 'leak-check', use: 'model' }, q)).then(p => p.map(x => x.text))];

test('text that a file marks restricted, or for fewer readers, is never published at the old level', async () => {
  const [old] = (await ask('Who approves shared folder access?')).body.passages as PassageT[], secret: NewDocumentT = { ...doc('NL-KB-02'), classification: 'restricted', readers: ['reviewer', 'admin'], passages: [SECRET] };
  const [seen] = await load([secret]);
  // The stricter level holds from the first upload, before anyone confirms the text.
  assert.deepEqual([seen!.outcome, seen!.tightened, seen!.access], ['needs_confirmation', true, { classification: 'restricted', readers: ['admin', 'reviewer'] }]);
  assert.deepEqual([(await open(old!.id)).status, await leaks('Who approves shared folder access?')], [404, [[], []]], 'the text saved earlier is covered too');
  const [saved] = await load([{ ...secret, replaces: seen!.version!, revision: seen!.revision! }]);
  assert.deepEqual([saved!.outcome, saved!.access, saved!.accessDiffers], ['new_version', seen!.access, false]);
  assert.deepEqual([await leaks(VAULT), await quotes(VAULT, 'admin')], [[[], []], ['NL-KB-02 v2 #1']]);
  // Confirmed in one request, for another document: the level and the text change together.
  await load([await over({ ...secret, code: 'NL-KB-03' })]);
  const both = await listed('NL-KB-03');
  assert.deepEqual([both.version, both.classification, both.readers, await leaks(VAULT)], [2, 'restricted', ['admin', 'reviewer'], [[], []]]);
});

test('the same text under a stricter file, one stricter in a single way, and one that leaves out the person loading it', async () => {
  const [same] = await load([{ ...doc('NL-KB-01'), classification: 'restricted' }]);
  assert.deepEqual([same!.outcome, same!.tightened, (await leaks(RESET))[1], await quotes(RESET)], ['unchanged', true, [], ['NL-KB-01 v1 #1']]);
  const [fewer] = await load([{ ...doc('NL-KB-03'), readers: ['reviewer', 'auditor'] }]);
  assert.deepEqual([fewer!.access, await quotes('When does a VPN session end?')], [{ classification: 'internal', readers: ['reviewer', 'auditor'] }, []]);
  const [mixed] = await load([{ ...doc('NL-KB-08'), classification: 'internal', readers: ['reviewer', 'operator'] }]);
  assert.deepEqual([mixed!.access, mixed!.tightened, mixed!.accessDiffers], [{ classification: 'restricted', readers: ['reviewer'] }, true, true], 'stricter where the file is, unchanged where it is not');
  const without: NewDocumentT = { ...doc('NL-KB-04'), classification: 'restricted', readers: ['admin'], passages: [SECRET] }, reply = await t.call(cookies.reviewer!, 'POST', `${K}/documents`, { source: 'f', documents: [await over(without)] }), [out] = reply.body.items as ImportedT[], left = await listed('NL-KB-04');
  assert.deepEqual([out!.outcome, out!.reason, left.version, left.classification, left.readers, await leaks(VAULT)], ['refused', 'would_lose_access', 1, 'restricted', ['admin', 'reviewer'], [[], []]]);
  assert.deepEqual(await decisions(reply.correlationId), ['document.manage allow permitted', 'document.manage deny would_lose_access'], 'one for making it stricter, one for the text');
});

test('a confirmation counts only for the access the person was shown', async () => {
  const next = await over({ ...doc('NL-KB-05'), readers: ['reviewer', 'operator'], passages: [SECRET] }), [seen] = await load([{ ...next, replaces: undefined, revision: undefined }]);
  assert.equal((await setReaders({ id: seen!.documentId!, revision: seen!.revision! }, ['reviewer', 'auditor'])).status, 200);
  const [late] = await load([{ ...next, replaces: seen!.version!, revision: seen!.revision! }]);
  assert.deepEqual([late!.outcome, late!.access!.readers, await leaks(VAULT)], ['needs_confirmation', ['reviewer'], [[], []]]);
  // Loading and changing access at the same moment, in either order, never ends wider than the file.
  for (const code of ['NL-KB-01', 'NL-KB-03', 'NL-KB-06', 'NL-KB-07']) {
    const d = await listed(code), strict: NewDocumentT = { ...doc(code), classification: 'restricted', readers: ['reviewer'], passages: [`${code} ${SECRET}`] };
    await Promise.all([load([{ ...strict, replaces: d.version, revision: d.revision }]), setReaders(d, ['reviewer', 'operator', 'sponsor'])]);
    const end = await listed(code);
    assert.deepEqual([end.readers, end.classification, await leaks(VAULT)], [['reviewer'], 'restricted', [[], []]], code);
  }
});

test('loading an old file after a removal does not bring back the wider access', async () => {
  await setReaders(await listed('NL-KB-03'), ['reviewer', 'auditor']); await remove(await listed('NL-KB-03'));
  await remove(await listed('NL-KB-08'));
  const wide: NewDocumentT[] = [doc('NL-KB-03'), { ...doc('NL-KB-08'), classification: 'internal', readers: [...ROLES] }], asked = await load(wide);
  assert.deepEqual(asked.map(i => [i.outcome, i.documentId, i.access]), [['needs_confirmation', null, { classification: 'internal', readers: ['reviewer', 'auditor'] }], ['needs_confirmation', null, { classification: 'restricted', readers: ['admin', 'reviewer'] }]]);
  assert.equal(await listed('NL-KB-03'), undefined, 'nothing is loaded before the person has seen that');
  const saved = await load(wide.map((d, i) => ({ ...d, replaces: asked[i]!.version!, revision: asked[i]!.revision! })));
  assert.deepEqual(saved.map(i => [i.outcome, i.version, i.access, i.accessDiffers]), asked.map(i => ['loaded', 2, i.access, true]));
  assert.deepEqual([await quotes('When does a VPN session end?'), await leaks(TAKEOVER)], [[], [[], []]]);
  // Removing and loading again and again does not wear the restriction down, and a stricter file still counts.
  await remove(await listed('NL-KB-03'));
  assert.deepEqual((await load([{ ...doc('NL-KB-03'), classification: 'restricted', readers: ['reviewer', 'operator'] }]))[0]!.access, { classification: 'restricted', readers: ['reviewer'] });
});

test('a stricter file for a removed document counts even if nobody confirms its text', async () => {
  await load([{ ...doc('NL-KB-03'), code: 'NL-KB-71', readers: ['reviewer', 'operator'] }, { ...doc('NL-KB-03'), code: 'NL-KB-72', readers: ['reviewer', 'operator'] }]);
  for (const code of ['NL-KB-71', 'NL-KB-72']) await remove(await listed(code));
  const wide = (code: string): NewDocumentT => ({ ...doc('NL-KB-03'), code, readers: ['reviewer', 'operator'] });
  const [asked, refused] = await load([{ ...wide('NL-KB-71'), classification: 'restricted', readers: ['reviewer', 'auditor'] }, { ...wide('NL-KB-72'), readers: ['operator'] }]);
  assert.deepEqual([asked!.outcome, asked!.access, refused!.outcome], ['needs_confirmation', { classification: 'restricted', readers: ['reviewer'] }, 'refused']);
  const again = await load([wide('NL-KB-71')]); assert.deepEqual([again[0]!.outcome, again[0]!.access], ['needs_confirmation', { classification: 'restricted', readers: ['reviewer'] }]);
  assert.equal(again[0]!.revision, asked!.revision, 'loading it again wears nothing down');
  assert.deepEqual((await load([{ ...wide('NL-KB-71'), replaces: again[0]!.version!, revision: again[0]!.revision! }]))[0]!.access, { classification: 'restricted', readers: ['reviewer'] });
});

test('an upgrade closes documents that an older version left more open than their file', async () => {
  const upgrade = readFileSync(new URL('../../packages/persistence/migrations/019_restrict_saved_documents.sql', import.meta.url), 'utf8');
  const codes = ['NL-KB-81', 'NL-KB-82', 'NL-KB-83', 'NL-KB-84'];
  const [changed, plain, settled, nobody] = await load(codes.map(code => ({ ...doc('NL-KB-03'), code, passages: [`${code} zebra text.`], classification: 'internal', readers: ['reviewer', 'operator', 'auditor'] })));
  await t.owner.query("UPDATE knowledge_document SET readers = '{operator}' WHERE id = $1", [nobody!.documentId]);
  // The replies as the older version saved them, without "tightened", and one as it is saved now.
  const reply = (d: ImportedT, more: object) => t.owner.query("INSERT INTO idempotency (tenant_id, actor_id, key, request_hash, status, response) VALUES ($1,$2,$3,'x',200,$4)", [NORTHLINE.id, id('reviewer'), `old-reply-${d.code}`, { items: [{ code: d.code, documentId: d.documentId, accessDiffers: true, ...more }] }]);
  await reply(changed!, {}); await reply(plain!, { accessDiffers: false }); await reply(settled!, { tightened: false }); await reply(nobody!, {});
  const before = (await t.owner.query('SELECT id, revision FROM knowledge_document WHERE id <> ALL($1) ORDER BY id', [[changed!.documentId, nobody!.documentId]])).rows;
  try {
    await t.owner.query(upgrade);
    const now = async (d: ImportedT) => { const { rows: [r] } = await t.owner.query('SELECT classification, readers, revision, removed_at IS NOT NULL AS removed FROM knowledge_document WHERE id = $1', [d.documentId]); return [r.classification, r.readers, r.revision, r.removed]; };
    assert.deepEqual(await now(changed!), ['restricted', ['reviewer'], 2, false]); assert.equal((await now(nobody!))[3], true, 'no reader who manages documents is left');
    assert.deepEqual((await t.owner.query('SELECT id, revision FROM knowledge_document WHERE id <> ALL($1) ORDER BY id', [[changed!.documentId, nobody!.documentId]])).rows, before, 'no other document changes');
    const found = await quotes('zebra text'); assert.ok(found.length && !found.some(q => /NL-KB-8[14]/.test(q)), found.join());
    // When 019 found no usable policy, the old readers were still there.
    const more = readFileSync(new URL('../../packages/persistence/migrations/022_restrict_remaining_records.sql', import.meta.url), 'utf8');
    assert.deepEqual((await now(nobody!))[1], ['operator']); await t.owner.query(more); assert.deepEqual((await now(nobody!))[1], ['reviewer']); assert.deepEqual(await now(changed!), ['restricted', ['reviewer'], 2, false]);
  } finally { await t.owner.query("DELETE FROM idempotency WHERE key LIKE 'old-reply-%'"); for (const code of codes) { const d = await listed(code); if (d) await remove(d); } }
});

test('a changed access list applies at once, to search, to citations and to older versions', async () => {
  const [p] = (await ask(RESET)).body.passages as PassageT[], seen = await listed('NL-KB-01');
  assert.equal((await setReaders(seen, ['admin', 'reviewer'])).status, 200);
  assert.deepEqual([await quotes(RESET), (await open(p!.id)).status, (await open(p!.id, 'admin')).status], [[], 404, 200]);
  const stale = await setReaders(seen, ['operator', 'reviewer']);
  assert.deepEqual([stale.status, stale.reason, await decisions(stale.correlationId)], [409, 'document_changed', ['document.manage deny document_changed']]);
  await load([await over({ ...doc('NL-KB-01'), passages: ['Something else.'] })]);
  assert.equal((await open(p!.id)).status, 404, 'an older version follows the list of today');
  assert.equal((await setReaders(await listed('NL-KB-01'), ['operator', 'reviewer'])).status, 200);
  assert.equal((await open(p!.id)).status, 200);
});

test('a removed document leaves search and citations, and its number is not used again', async () => {
  const [p] = (await ask(RESET)).body.passages as PassageT[], seen = await listed('NL-KB-01');
  assert.equal((await remove({ ...seen, revision: 9 })).reason, 'document_changed');
  assert.equal((await remove(seen)).status, 200);
  const after = await open(p!.id);
  assert.deepEqual([await quotes(RESET), after.status, await listed('NL-KB-01'), (await remove(seen)).status], [[], 404, undefined, 404]);
  assert.deepEqual(await load([doc('NL-KB-01')]).then(([i]) => [i!.outcome, i!.version]), ['loaded', 2]);
  assert.deepEqual([await quotes(RESET), (await open(p!.id)).status], [['NL-KB-01 v2 #1'], 404]);
});

test('nobody manages a document they may not read, or takes their own role off its list', async () => {
  const seen = await listed('NL-KB-02'), own = await setReaders(seen, ['admin']);
  assert.deepEqual([own.status, own.reason, await decisions(own.correlationId)], [403, 'would_lose_access', ['document.manage deny would_lose_access']]);
  assert.deepEqual((await load([{ ...doc('NL-KB-02'), code: 'NL-KB-50', readers: ['admin'] }]))[0]!.reason, 'not_on_access_list');
  await t.owner.query("UPDATE knowledge_document SET readers = '{admin}' WHERE id = $1", [seen.id]);
  for (const r of [await setReaders(seen, ['admin', 'reviewer']), await remove(seen)]) assert.deepEqual([r.status, r.reason, await decisions(r.correlationId)], [404, 'not_found', ['document.manage deny not_on_access_list']]);
  assert.deepEqual((await load([{ ...doc('NL-KB-02'), passages: ['Mine now.'], replaces: 1, revision: 1 }]))[0], { code: 'NL-KB-02', outcome: 'refused', reason: 'not_on_access_list', documentId: null, version: null, revision: null, access: null, tightened: false, accessDiffers: false });
});

test('two changes at the same moment: one is saved, the other is told', async () => {
  const seen = await listed('NL-KB-03'), replies = await Promise.all([setReaders(seen, ['reviewer']), setReaders(seen, ['reviewer', 'operator'])]);
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 409]);
  for (const code of ['NL-KB-04', 'NL-KB-05', 'NL-KB-06', 'NL-KB-07']) {
    const all = await Promise.all([1, 2, 3].map(n => load([{ ...doc(code), passages: [`Changed ${n}.`], replaces: 1, revision: 1 }])));
    assert.deepEqual(all.map(([i]) => i!.outcome).sort(), ['needs_confirmation', 'needs_confirmation', 'new_version'], code);
  }
});

test('each role can do only what it may, and the document list hides titles from those who may not read', async () => {
  const seen = await listed('NL-KB-05');
  for (const role of ['admin', 'sponsor', 'operator', 'auditor']) for (const r of [await t.call(cookies[role]!, 'POST', `${K}/documents`, { source: 'x', documents: [doc('NL-KB-01')] }), await setReaders(seen, ['reviewer', role], role), await remove(seen, role)])
    assert.deepEqual([r.status, r.reason, await decisions(r.correlationId)], [403, 'role_not_permitted', ['document.manage deny role_not_permitted']], role);
  for (const role of ['sponsor', 'operator']) assert.equal((await t.call(cookies[role]!, 'GET', `${K}/documents`)).reason, 'role_not_permitted');
  for (const path of ['answer?q=hello', 'documents', 'evaluation', `passages/${crypto.randomUUID()}`]) assert.equal((await t.call('', 'GET', `${K}/${path}`)).status, 401);
  const hidden = await listed('NL-KB-08', 'auditor');
  assert.deepEqual([hidden.title, hidden.source, hidden.contentHash, hidden.mayRead, hidden.readers], [null, null, null, false, ['admin', 'reviewer']]);
  assert.equal((await listed('NL-KB-08')).title, doc('NL-KB-08').title);
  assert.deepEqual((await list('auditor')).map(d => d.code), documents.filter(d => d.organization === 'northline').map(d => d.code));
});

test('one organization cannot see or change the documents of another', async () => {
  const seen = await listed('NL-KB-01');
  assert.deepEqual((await list('harbor-reviewer')).map(d => d.code), ['HV-KB-01', 'HV-KB-02']);
  for (const r of [await setReaders(seen, ['reviewer'], 'harbor-reviewer'), await remove(seen, 'harbor-reviewer')]) assert.deepEqual([r.status, await decisions(r.correlationId)], [404, ['document.manage deny not_found']]);
  for (const table of ['knowledge_document', 'knowledge_version', 'knowledge_passage']) {
    const { rows } = await withTenant(t.pool, HARBOR.id, tx => tx.query(`SELECT DISTINCT tenant_id FROM ${table}`));
    assert.deepEqual(rows, [{ tenant_id: HARBOR.id }], table);
  }
});

test('while the platform is stopped people can read, but nothing about documents changes', async () => {
  const seen = await listed('NL-KB-01');
  await t.owner.query('UPDATE platform_state SET stopped = true WHERE tenant_id = $1', [NORTHLINE.id]);
  try {
    assert.deepEqual(await quotes(RESET), ['NL-KB-01 v1 #1']);
    for (const r of [await setReaders(seen, ['reviewer']), await remove(seen), await t.call(cookies.reviewer!, 'POST', `${K}/documents`, { source: 'x', documents: [doc('NL-KB-01')] })]) assert.equal(r.reason, 'platform_stopped');
  } finally { await t.owner.query('UPDATE platform_state SET stopped = false WHERE tenant_id = $1', [NORTHLINE.id]); }
});

test('S10, reading half: later modules get only what the person may read now, and never restricted text for a model', async () => {
  const [p] = (await ask(TAKEOVER, 'reviewer')).body.passages as PassageT[];
  const as = <T>(personId: string, use: Reader['use'], work: (r: Reader) => Promise<T>, tenantId = NORTHLINE.id) => withTenant(t.workerPool, tenantId, tx => work({ tx, tenantId, personId, correlationId: 'agent-check', use }));
  const found = (personId: string, use: Reader['use'], q = TAKEOVER, tenantId?: string) => as(personId, use, async r => (await findPassages(r, q)).map(x => `${x.code}#${x.number}`), tenantId);
  assert.deepEqual([await found(id('reviewer'), 'quote'), await found(id('reviewer'), 'model'), await found(id('operator'), 'quote'), await found(id('reviewer'), 'model', RESET)], [['NL-KB-08#1'], [], [], ['NL-KB-01#1']]);
  assert.equal((await as(id('reviewer'), 'quote', r => openPassage(r, p!.id)))!.text, p!.text);
  for (const [who, use] of [['reviewer', 'model'], ['operator', 'quote']] as const) assert.equal(await as(id(who), use, r => openPassage(r, p!.id)), null);
  assert.deepEqual(await found(id('reviewer'), 'model', 'What does NL-KB-08 say about evidence?'), []);
  await assert.rejects(found(id('reviewer'), 'quote', TAKEOVER, HARBOR.id), /foreign key/, 'a person of another organization is a mistake in the caller, and fails');
  const reasons = (await t.owner.query("SELECT DISTINCT reason_code FROM policy_decision WHERE correlation_id = 'agent-check' ORDER BY 1")).rows.map(r => r.reason_code);
  assert.deepEqual(reasons, ['not_for_models', 'not_on_access_list']);
  // Checked at the moment of use: a role change, a suspension or a missing policy counts from the next call, inside the same transaction too.
  await as(id('reviewer'), 'quote', async r => {
    assert.equal((await findPassages(r, TAKEOVER)).length, 1);
    await t.owner.query("UPDATE membership SET role = 'operator' WHERE user_id = $1", [r.personId]);
    try { assert.deepEqual([await findPassages(r, TAKEOVER), await openPassage(r, p!.id)], [[], null]); } finally { await t.owner.query("UPDATE membership SET role = 'reviewer' WHERE user_id = $1", [r.personId]); cookies.reviewer = await t.as('reviewer'); }
    await t.owner.query('UPDATE policy_version SET active = false WHERE tenant_id = $1', [NORTHLINE.id]);
    try { assert.deepEqual([await findPassages(r, RESET), await openPassage(r, p!.id)], [[], null]); } finally { await t.owner.query('UPDATE policy_version SET active = true WHERE tenant_id = $1', [NORTHLINE.id]); }
  });
  await assert.rejects(withTenant(t.workerPool, NORTHLINE.id, tx => tx.query("UPDATE knowledge_document SET readers = '{operator}'")), /permission denied/);
});

test('restricted text and questions reach no event, decision, stored reply or log', async () => {
  const lines: string[] = [], write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: any, ...rest: any[]) => { lines.push(String(chunk)); return (write as any)(chunk, ...rest); }) as typeof process.stdout.write;
  try {
    const [p] = (await ask(PAYMENT, 'reviewer')).body.passages as PassageT[];
    assert.equal(p!.code, 'NL-KB-08'); await open(p!.id, 'reviewer'); await open(p!.id); await ask(PAYMENT);
    await load([await over({ ...doc('NL-KB-08'), title: 'Another secret title', passages: ['Zebra crossing.'] })]);
    await setReaders(await listed('NL-KB-08'), ['reviewer']); await remove(await listed('NL-KB-08'));
  } finally { process.stdout.write = write; }
  const kept = JSON.stringify([lines, (await t.owner.query('SELECT envelope FROM event')).rows, (await t.owner.query('SELECT * FROM policy_decision')).rows, (await t.owner.query('SELECT * FROM idempotency')).rows]);
  for (const text of [...doc('NL-KB-08').passages, doc('NL-KB-08').title, 'Zebra', 'Another secret', 'payment demand', 'payment%20demand']) assert.ok(!kept.includes(text), text);
  const events = (await t.owner.query("SELECT envelope->>'type' AS type FROM event WHERE envelope->>'type' LIKE 'knowledge.%' ORDER BY seq DESC LIMIT 3")).rows.map(r => r.type);
  assert.deepEqual(events, ['knowledge.document_removed', 'knowledge.access_changed', 'knowledge.document_loaded']);
});

test('odd questions get an answer or a clear refusal, never an error', async () => {
  for (const q of ["'; DROP TABLE knowledge_document; --", 'a & b | !c <-> d', "it's \\ 'quoted\\'", '((((', 'a:* b:A', 'http://x.example/a?b=c&d=\\e', '😀😀😀', '100% _ %', 'x'.repeat(300), '-- /* */ $1 $$', 'C:\\temp\\file.txt \\\\server\\share']) assert.equal((await ask(q)).status, 200, q);
  for (const q of ['', '  ', 'ab', 'x'.repeat(301), 'a\u0000bcd']) assert.equal((await ask(q)).status, 422, q);
  for (const d of [{ ...doc('NL-KB-01'), code: 'nl-1' }, { ...doc('NL-KB-01'), readers: [] }, { ...doc('NL-KB-01'), readers: ['root'] }, { ...doc('NL-KB-01'), passages: [] }]) assert.equal((await t.call(cookies.reviewer!, 'POST', `${K}/documents`, { source: 'x', documents: [d] })).status, 422);
  assert.equal((await t.call(cookies.reviewer!, 'POST', `${K}/documents`, { source: 'x', documents: [doc('NL-KB-01'), doc('NL-KB-01')] })).status, 422);
});

test('the results shown belong to this search and these fixtures, and hold counts only', async () => {
  const saved = results(), shown = (await t.call(cookies.sponsor!, 'GET', `${K}/evaluation`)).body.evaluation, { searchHash, corpusHash, questionsHash } = saved;
  // If this fails, the search changed after it was measured. Its held-out questions are used up, so a new claim needs new ones.
  assert.deepEqual([{ searchHash, corpusHash, questionsHash }, saved.settings], [hashes(), SETTINGS]);
  assert.deepEqual(shown, saved); assert.doesNotMatch(JSON.stringify(shown), /\b(Q\d\d|(NL|HV)-KB)\b|\?/);
});

test('the platform cannot reach the questions or the expected answers', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..'), seen = new Set<string>(), queue = ['apps/api/main.ts', 'apps/worker/main.ts', 'apps/web/src/main.tsx', 'scripts/start.ts', 'scripts/stack.ts'].map(f => resolve(root, f));
  for (let file = queue.pop(); file; file = queue.pop()) {
    if (seen.has(file) || !/\.tsx?$/.test(file)) continue;
    seen.add(file);
    const code = readFileSync(file, 'utf8'), name = relative(root, file);
    assert.ok(!name.includes('evaluation/') && !name.startsWith('docs/') && !/\.test\./.test(name), name);
    assert.ok(!/questions\.csv|docs\/scenario/.test(code.replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')), name);
    for (const m of code.matchAll(/(?:from|import)\s*\(?\s*'(\.[^']+)'/g)) queue.push(resolve(dirname(file), m[1]!));
  }
  for (const f of ['index.ts', 'read.ts', 'search.ts', 'page.tsx']) assert.ok(seen.has(resolve(root, 'modules/knowledge', f)), f);
});
