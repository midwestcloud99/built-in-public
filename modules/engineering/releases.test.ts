// Release records and rollback readiness, through the real API on a private database.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test, { after, before, beforeEach } from 'node:test';
import { createServer } from '../../apps/api/server.ts';
import { HARBOR, NORTHLINE } from '../../fixtures/seed.ts';
import { withTenant } from '../../packages/persistence/index.ts';
import { openTestApi } from '../../tests/support.ts';
import { MODULES } from '../registry.ts';
import type { ReleaseDetailT } from './contract.ts';

const E = '/modules/engineering', id = (role: string) => NORTHLINE.users.find(u => u.role === role)!.id, NOWHERE = '00000000-0000-4000-8000-00000000dead';
const file = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8'), sha = (s: string) => createHash('sha256').update(s).digest('hex');
const PINNED = file('./pinned/contract-1.6.0.json'), HASH = sha(file('../../packages/contracts/openapi.json'));
let t: Awaited<ReturnType<typeof openTestApi>>, cookies: Record<string, string>, n = 0;
const commit = () => sha(`commit ${++n}`).slice(0, 40), OLDER = sha('the older release').slice(0, 40);
const post = (by: string, path: string, body?: object) => t.call(cookies[by]!, 'POST', `${E}/releases${path}`, body);
const propose = (over: object = {}, by = 'operator') => post(by, '', { commit: commit(), contractHash: HASH, summary: 'A test release', breakingStatement: null, ...over });
const view = async (release: string, by = 'reviewer') => (await t.call(cookies[by]!, 'GET', `${E}/releases/${release}`)).body as ReleaseDetailT;
const TESTS = { kind: 'tests', outcome: 'passed', counts: { passed: 10, failed: 0, skipped: 1 }, command: 'npm test', note: null };
const report = (release: string, over: object = {}, by = 'operator') => post(by, `/${release}/evidence`, { ...TESTS, ...over });
const checked = async (release: string) => { for (const over of [{}, { kind: 'typecheck', counts: null }, { kind: 'build', counts: null }]) assert.equal((await report(release, over)).status, 201); };
const approve = async (release: string, over: object = {}, by = 'reviewer', from?: ReleaseDetailT) => { const d = from ?? await view(release); return post(by, `/${release}/approve`, { seen: d.seen, evidenceIds: d.evidence.map(e => e.id), acceptBreaking: false, ...over }); };
const answer = (r: { status: number; reason?: string }) => [r.status, r.reason];
const decisions = async (r: { correlationId: unknown }) => (await t.owner.query("SELECT action || ' ' || outcome || ' ' || reason_code AS d FROM policy_decision WHERE correlation_id=$1", [r.correlationId])).rows.map(x => x.d);
/** Gives someone another role and signs them in again. */
const role = async (who: string, to: string) => { await t.owner.query('UPDATE membership SET role=$2 WHERE user_id=$1', [id(who), to]); cookies[who] = (await t.login(`${who}@northline.example`)).cookie; };
/** An approved release from before this module: its real contract, and the database changes there were then. */
async function older(document = PINNED) {
  const release = '00000000-0000-4000-8000-00000000aaaa', { rows } = await t.owner.query("SELECT name, checksum FROM schema_migration WHERE name < '014' ORDER BY name");
  await t.owner.query('INSERT INTO api_contract (tenant_id, hash, version, document) VALUES ($1,$2,$3,$4)', [NORTHLINE.id, sha(document), '1.6.0', document]);
  await t.owner.query("INSERT INTO release (id, tenant_id, commit_sha, summary, contract_hash, migrations, status, author_id, decided_by, decided_at, seen, seen_evidence, accepted_breaking) VALUES ($1,$2,$3,'Before this module',$4,$5,'approved',$6,$7,now(),'x','{}',false)",
    [release, NORTHLINE.id, OLDER, sha(document), JSON.stringify(rows), id('operator'), id('reviewer')]);
  return release;
}
before(async () => { t = await openTestApi(); cookies = Object.fromEntries(await Promise.all(['admin', 'sponsor', 'reviewer', 'operator', 'auditor'].map(async r => [r, await t.as(r)]))); });
beforeEach(async () => { for (const table of ['release_evidence', 'release', 'api_contract']) await t.owner.query(`DELETE FROM ${table}`); });
after(async () => { await t?.close(); });

test('a release goes from proposal to approval by someone else, and each answer is recorded once', async () => {
  const made = await propose({ summary: 'Typed summary text' }), r = made.body; assert.deepEqual([made.status, r.status, r.author, r.contractHash], [201, 'proposed', 'Casey Lin', HASH]); assert.deepEqual(await decisions(made), ['release.propose allow permitted']);
  assert.deepEqual(answer(await approve(r.id)), [409, 'checks_not_passed']);
  await checked(r.id); await report(r.id, { kind: 'other', counts: null, command: 'typed command text', note: 'typed note text' });
  const seen = await view(r.id); assert.deepEqual(seen.evidence.map(e => [e.kind, e.reportedBy, e.outcome]), [['contract', null, 'recorded'], ['database', null, 'recorded'], ['tests', 'Casey Lin', 'passed'], ['typecheck', 'Casey Lin', 'passed'], ['build', 'Casey Lin', 'passed'], ['other', 'Casey Lin', 'passed']]);
  assert.deepEqual([seen.comparison, seen.rollback.target], [null, null], 'nothing came before it');
  for (const by of ['admin', 'sponsor', 'operator', 'auditor']) assert.deepEqual(answer(await approve(r.id, {}, by)), [403, 'role_not_permitted'], by);
  const done = await approve(r.id); assert.deepEqual([done.status, done.body.status, done.body.decidedBy], [200, 'approved', 'Jordan Blake']); assert.deepEqual(await decisions(done), ['release.approve allow permitted']);
  const kept = await view(r.id, 'auditor'); assert.deepEqual(kept.approvedEvidence, seen.evidence.map(e => e.id)); assert.equal((await t.owner.query('SELECT seen FROM release WHERE id=$1', [r.id])).rows[0].seen, seen.seen);
  const again = await approve(r.id); assert.deepEqual(answer(again), [409, 'not_awaiting_decision']); assert.deepEqual(await decisions(again), ['release.approve deny not_awaiting_decision']);
  for (const [what, result] of [['report', await report(r.id)], ['turn down', await post('reviewer', `/${r.id}/turn-down`)]] as const) assert.deepEqual(answer(result), [409, 'not_awaiting_decision'], what);
  const events = JSON.stringify((await t.owner.query("SELECT envelope FROM event WHERE envelope->'data'->>'releaseId'=$1", [r.id])).rows); assert.match(events, /release\.proposed.*release\.evidence_reported.*release\.approved/); assert.doesNotMatch(events, /typed/i);
});

test('the recorded contract is the one this server serves, and its hash is that of the file in the code', async () => {
  const { body: { items } } = await t.call(cookies.auditor!, 'GET', `${E}/contracts`); assert.deepEqual(items.map((k: { source: string; hash: string }) => [k.source, k.hash]), [['running', HASH], ['pinned', sha(PINNED)]]);
  const stale = await propose({ contractHash: sha(PINNED) }); assert.deepEqual(answer(stale), [409, 'contract_changed']); assert.deepEqual(await decisions(stale), ['release.propose deny contract_changed']);
  // Another version of the code, on the same database.
  const other = await createServer(t.pool, MODULES.filter(m => m.name !== 'knowledge')); try {
    const send = (method: 'GET' | 'POST', url: string, payload?: object) => other.inject({ method, url: `/api/v1${E}${url}`, payload, headers: { cookie: cookies.operator!, 'idempotency-key': `other-test-${++n}` } });
    const served = (await send('GET', '/contracts')).json().items[0].hash; assert.notEqual(served, HASH);
    assert.equal((await send('POST', '/releases', { commit: commit(), contractHash: HASH, summary: 'Seen on another version', breakingStatement: null })).json().error.reason, 'contract_changed');
    const c = (await send('GET', `/comparison?from=${sha(PINNED)}`)).json(); assert.ok(c.findings.some((f: { where: string; message: string }) => /knowledge/.test(f.where) && f.message === 'This route was removed.'), 'removed routes');
  } finally { await other.close(); }
});

test('nobody who worked on a release can approve it, whatever their role becomes', async () => {
  const r = (await propose()).body; await checked(r.id);
  await role('sponsor', 'operator'); assert.equal((await report(r.id, { kind: 'other', counts: null }, 'sponsor')).status, 201);
  for (const who of ['operator', 'sponsor']) { await role(who, 'reviewer'); const own = await approve(r.id, {}, who); assert.deepEqual(answer(own), [403, 'separation_of_duties'], who); assert.deepEqual(await decisions(own), ['release.approve deny separation_of_duties']); await role(who, who); }
  assert.equal((await approve(r.id)).status, 200);
  await assert.rejects(t.owner.query('UPDATE release SET decided_by=author_id WHERE id=$1', [r.id]), /check/, 'the database refuses it too');
});

test('approval names the evidence that was read, and anything new has to be read first', async () => {
  const r = (await propose()).body; await checked(r.id); const old = await view(r.id);
  await report(r.id, { counts: { passed: 11, failed: 0, skipped: 0 } });
  const late = await approve(r.id, {}, 'reviewer', old); assert.deepEqual(answer(late), [409, 'evidence_changed']); assert.deepEqual(await decisions(late), ['release.approve deny evidence_changed']);
  const now = await view(r.id); assert.deepEqual(now.evidence.filter(e => e.kind === 'tests').map(e => [e.passed, e.current]), [[10, false], [11, true]], 'the older result stays');
  for (const evidenceIds of [[], old.evidence.map(e => e.id), now.evidence.map(() => now.evidence[0]!.id)]) assert.deepEqual(answer(await approve(r.id, { evidenceIds })), [409, 'evidence_changed']);
  assert.deepEqual(answer(await approve(r.id, { seen: old.seen })), [409, 'release_changed']);
  await t.owner.query("UPDATE release_evidence SET passed=12 WHERE id=$1", [now.evidence.at(-1)!.id]); assert.deepEqual(answer(await approve(r.id, {}, 'reviewer', now)), [409, 'release_changed'], 'the same entry with another number');
  // At the same moment: whichever comes first, nothing is approved that the approver did not read.
  const read = await view(r.id), [added, decided] = await Promise.all([report(r.id, { counts: { passed: 0, failed: 3, skipped: 0 }, outcome: 'failed' }), approve(r.id, {}, 'reviewer', read)]);
  assert.deepEqual([[201, 409], [409, 200]].some(p => p[0] === added.status && p[1] === decided.status), true, `${added.status} ${decided.status}`);
});

test('only the latest result of each check counts, and a failure cannot be reported as a pass', async () => {
  const r = (await propose()).body; await checked(r.id); assert.equal((await report(r.id, { outcome: 'failed', counts: { passed: 9, failed: 1, skipped: 0 } })).status, 201);
  assert.deepEqual(answer(await approve(r.id)), [409, 'checks_not_passed']); await report(r.id); assert.equal((await approve(r.id)).status, 200);
  const next = (await propose()).body;
  for (const over of [{ counts: { passed: 9, failed: 1, skipped: 0 } }, { counts: { passed: 0, failed: 0, skipped: 5 } }, { counts: null }, { kind: 'build' }, { kind: 'contract', counts: null }, { reportedBy: 'CI' }, { command: ' ' }]) assert.deepEqual(answer(await report(next.id, over)), [422, 'invalid_body'], JSON.stringify(over));
  for (const over of [{ commit: 'abc1234' }, { commit: 'main' }, { commit: 'A'.repeat(40) }, { contractVersion: '9' }]) assert.deepEqual(answer(await propose(over)), [422, 'invalid_body'], JSON.stringify(over));
});

test('a contract that breaks callers has to be stated by the author and accepted by the approver', async () => {
  const before = await older(), silent = await propose(); assert.deepEqual(answer(silent), [409, 'breaking_not_stated']); assert.deepEqual(await decisions(silent), ['release.propose deny breaking_not_stated']);
  const r = (await propose({ breakingStatement: 'Callers must ignore actions they do not know.' })).body, d = await view(r.id); await checked(r.id);
  assert.equal(d.baselineId, before); assert.ok(d.comparison!.breaking > 0, 'it breaks callers'); assert.match(JSON.stringify(d.comparison!.findings[0]), /allowedActions.*release\.read/);
  const refused = await approve(r.id); assert.deepEqual(answer(refused), [409, 'breaking_not_accepted']); assert.deepEqual(await decisions(refused), ['release.approve deny breaking_not_accepted']);
  const other = (await propose({ breakingStatement: 'The same change in another commit.' })).body; await checked(other.id);
  assert.equal((await approve(r.id, { acceptBreaking: true })).status, 200); assert.equal((await view(r.id)).acceptedBreaking, true);
  assert.deepEqual(answer(await approve(other.id, { acceptBreaking: true })), [409, 'baseline_replaced'], 'it was compared with a release that is no longer the latest');
  const same = (await propose()).body; assert.deepEqual([(await view(same.id)).baselineId, (await view(same.id)).comparison!.breaking], [r.id, 0], 'the next one is compared with the newest');
  // A change that only a person can judge needs the same two steps.
  await checked(same.id); await t.owner.query("UPDATE release SET comparison=jsonb_set(comparison, '{notChecked}', '1') WHERE id=$1", [same.id]);
  assert.deepEqual(answer(await approve(same.id, { acceptBreaking: true })), [409, 'breaking_not_stated']);
});

test('what undoing a release would take is stated, including what cannot be undone', async () => {
  const before = await older(), r = (await propose({ breakingStatement: 'Callers must ignore actions they do not know.' })).body, { rollback: u } = await view(r.id);
  assert.deepEqual([u.target!.id, u.target!.commit, u.target!.contractHash], [before, OLDER, sha(PINNED)]);
  assert.ok(u.databaseChanges.includes('016_engineering.sql') && !u.databaseChanges.some(m => m < '014'), JSON.stringify(u.databaseChanges));
  assert.ok(['release.read', 'release.propose', 'release.report', 'release.approve', 'release.turn_down'].every(a => u.unknownActions!.includes(a)) && !u.unknownActions!.includes('run.start'), 'the newer actions, and only those'); assert.ok(u.callersBroken! >= 8, 'every route of this module would go');
  // A database that started with this version has no policy the older code understands. One that was upgraded does.
  assert.deepEqual([u.ignoresUnknownActions, u.restorablePolicy], [false, null]);
  // From contract 1.8.0 on, the code ignores what it does not know.
  for (const [version, ignores] of [['1.7.9', false], ['1.8.0', true], ['1.10.0', true], ['2.0.0', true]] as const) {
    await t.owner.query('UPDATE api_contract SET version=$2 WHERE hash=$1', [sha(PINNED), version]);
    try { assert.equal((await view(r.id)).rollback.ignoresUnknownActions, ignores, version); } finally { await t.owner.query("UPDATE api_contract SET version='1.6.0' WHERE hash=$1", [sha(PINNED)]); }
  }
  await t.owner.query(`INSERT INTO policy_version (tenant_id, version, rules, active, activated_at) SELECT tenant_id, 90, jsonb_set(rules, '{allow}', (SELECT jsonb_object_agg(key, value) FROM jsonb_each(rules->'allow') WHERE key = ANY($2))), false, now() FROM policy_version WHERE active AND tenant_id=$1`, [NORTHLINE.id, JSON.parse(PINNED).paths['/api/v1/session'].get.responses[200].content['application/json'].schema.properties.allowedActions.items.enum]);
  try { assert.equal((await view(r.id)).rollback.restorablePolicy, 90); } finally { await t.owner.query('DELETE FROM policy_version WHERE version=90'); }
  // It follows the policy that is active now.
  await t.owner.query("UPDATE policy_version SET rules=jsonb_set(rules, '{allow}', (rules->'allow') - 'release.report') WHERE active AND tenant_id=$1", [NORTHLINE.id]);
  try { const now = await view(r.id); assert.ok(!now.rollback.unknownActions!.includes('release.report'), 'an action the policy no longer names'); } finally { await t.owner.query("UPDATE policy_version SET rules=jsonb_set(rules, '{allow,release.report}', '[\"operator\"]') WHERE active AND tenant_id=$1", [NORTHLINE.id]); }
  await checked(r.id); await approve(r.id, { acceptBreaking: true });
  const next = await view((await propose()).body.id); assert.deepEqual([next.rollback.databaseChanges, next.rollback.callersBroken], [[], 0]);
  await t.owner.query("INSERT INTO schema_migration VALUES ('998_changed.sql','new',now())"); try { assert.deepEqual((await view((await propose()).body.id)).rollback.databaseChanges, ['998_changed.sql']); } finally { await t.owner.query("DELETE FROM schema_migration WHERE name='998_changed.sql'"); }
});

test('a database change applied later is shown, and an earlier reading no longer counts', async () => {
  await older(); const first = (await propose({ breakingStatement: 'Callers must ignore actions they do not know.' })).body; await checked(first.id); assert.equal((await approve(first.id, { acceptBreaking: true })).status, 200);
  const r = (await propose()).body; await checked(r.id); const read = await view(r.id); assert.deepEqual([read.rollback.databaseChanges, read.rollback.appliedSinceProposed], [[], []]);
  await t.owner.query("INSERT INTO schema_migration VALUES ('997_later.sql','new',now())");
  try {
    const now = await view(r.id); assert.deepEqual([now.rollback.databaseChanges, now.rollback.appliedSinceProposed], [['997_later.sql'], ['997_later.sql']]);
    assert.deepEqual(answer(await approve(r.id, {}, 'reviewer', read)), [409, 'release_changed'], 'what undoing takes is part of what was read'); assert.equal((await approve(r.id)).status, 200);
  } finally { await t.owner.query("DELETE FROM schema_migration WHERE name='997_later.sql'"); }
});

test('the latest approval is the last one made, also when the clock stepped back', async () => {
  const first = await older(), stale = (await propose({ breakingStatement: 'Callers must ignore actions they do not know.' })).body, second = (await propose({ breakingStatement: 'Callers must ignore actions they do not know.' })).body;
  assert.equal((await view(stale.id)).baselineId, first); for (const r of [stale, second]) await checked(r.id);
  assert.equal((await approve(second.id, { acceptBreaking: true })).status, 200);
  await t.owner.query("UPDATE release SET decided_at = now() + interval '1 hour', created_at = now() + interval '1 hour' WHERE id = $1", [first]);
  assert.deepEqual(answer(await approve(stale.id, { acceptBreaking: true })), [409, 'baseline_replaced']);
  const items = (await t.call(cookies.auditor!, 'GET', `${E}/releases`)).body.items as { id: string; status: string }[]; assert.deepEqual(items.filter(r => r.status === 'approved').map(r => r.id), [second.id, first]);
  const next = await view((await propose()).body.id); assert.deepEqual([next.baselineId, next.comparison!.breaking], [second.id, 0], 'compared with the last one approved');
  const kept = (await t.call(cookies.auditor!, 'GET', `${E}/contracts`)).body.items; assert.deepEqual(kept.map((k: { source: string }) => k.source), ['running', 'release']);
});

test('decisions made before they were numbered are put in the order of what each was compared with', async () => {
  const text = readFileSync(new URL('../../packages/persistence/migrations/023_release_rules_in_database.sql', import.meta.url), 'utf8'), part = text.slice(text.indexOf('ALTER TABLE release ADD COLUMN seq'), text.indexOf('CREATE SEQUENCE release_decision_seq')), db = await t.owner.connect();
  try {
    await db.query("BEGIN; SET LOCAL search_path = pg_temp; CREATE TEMP TABLE release (id int, baseline_id int, status text, created_at int, decided_at int); INSERT INTO release VALUES (1,NULL,'approved',1,9),(2,1,'approved',2,5),(3,2,'approved',3,7),(4,2,'turned_down',4,8),(5,3,'proposed',5,NULL)");
    await db.query(part); await db.query("INSERT INTO release (id, status) VALUES (6,'proposed')");
    assert.deepEqual((await db.query('SELECT id, seq::int, decision_seq::int AS decided FROM release ORDER BY id')).rows.map(r => [r.id, r.seq, r.decided]), [[1, 1, 1], [2, 2, 2], [3, 3, 3], [4, 4, 4], [5, 5, null], [6, 7, null]]);
  } finally { await db.query('ROLLBACK'); db.release(); }
});

test('running out of time does not make a reading out of date, and a finished comparison is kept', async () => {
  const statement = { breakingStatement: 'Callers must ignore actions they do not know.' }, counts = (d: ReleaseDetailT) => [d.rollback.callersBroken, d.rollback.callersNotChecked];
  /** Every look at the clock finds that five more seconds have passed. */
  const slow = async <T>(work: () => Promise<T>) => { const { now } = performance; let passed = now.call(performance); performance.now = () => passed += 5000; try { return await work(); } finally { performance.now = now; } };
  // A text no other test compared, so nothing is known about it yet.
  await older(PINNED + ' '); const r = (await propose(statement)).body; await checked(r.id);
  const short = await slow(() => view(r.id)), full = await view(r.id), kept = await slow(() => view(r.id));
  assert.deepEqual(counts(short), [null, null], 'a comparison that was cut short gives no number'); assert.ok(full.rollback.callersBroken! > 0, 'the real number');
  assert.deepEqual(counts(kept), counts(full), 'the finished one is kept'); assert.equal(short.seen, full.seen);
  assert.equal((await approve(r.id, { acceptBreaking: true }, 'reviewer', short)).status, 200);
});

test('an earlier policy without the policy permissions counts as a way back, because restoring adds them', async () => {
  await older(); const r = (await propose({ breakingStatement: 'Callers must ignore actions they do not know.' })).body;
  const old = (without: string[]) => t.owner.query(`INSERT INTO policy_version (tenant_id, version, rules, active, activated_at) SELECT tenant_id, 91, jsonb_set(rules, '{allow}', (SELECT jsonb_object_agg(key, value) FROM jsonb_each(rules->'allow') WHERE key ~ '^(initiative|run|decision|membership|policy)\.' AND key <> ALL ($2))), false, now() FROM policy_version WHERE active AND tenant_id=$1`, [NORTHLINE.id, without]);
  for (const [without, expected] of [[['policy.draft', 'policy.activate'], 91], [['decision.read'], null]] as const) { await old([...without]); try { assert.equal((await view(r.id)).rollback.restorablePolicy, expected, without.join()); } finally { await t.owner.query('DELETE FROM policy_version WHERE version=91'); } }
});

test('changes to releases wait for each other, and reading does not', async () => {
  const r = (await propose()).body; await checked(r.id); const read = await view(r.id), holder = await t.owner.connect(), key = "hashtextextended('releases:' || $1, 7406)";
  try {
    for (const [what, send] of [['report', () => report(r.id, { kind: 'other', counts: null })], ['propose', () => propose()], ['approve', () => approve(r.id, {}, 'reviewer', read)], ['turn down', () => post('reviewer', `/${r.id}/turn-down`)]] as const) {
      await holder.query(`SELECT pg_advisory_lock(${key})`, [NORTHLINE.id]); let ended = false; const sent = send().finally(() => { ended = true; });
      await new Promise(done => setTimeout(done, 400)); assert.equal(ended, false, `${what} must wait`); if (what === 'report') assert.equal((await view(r.id)).id, r.id);
      await holder.query(`SELECT pg_advisory_unlock(${key})`, [NORTHLINE.id]); await sent;
    }
  } finally { await holder.query('SELECT pg_advisory_unlock_all()'); holder.release(); }
});

test('the database keeps the release rules against the API\'s own login', async () => {
  const r = (await propose()).body; await checked(r.id); const evidence = (await view(r.id)).evidence.map(e => e.id), sql = (text: string, values: unknown[] = []) => withTenant(t.pool, NORTHLINE.id, tx => tx.query(text, values));
  const decide = (by: string, ids: string[]) => sql("UPDATE release SET status='approved', decided_by=$2, decided_at=now(), seen='x', seen_evidence=$3, accepted_breaking=false WHERE id=$1", [r.id, by, ids]), refused = /row-level security/;
  // Someone else reported a result too, so they are not the author but did work on it.
  await t.owner.query("INSERT INTO release_evidence (id, tenant_id, release_id, kind, reported_by, outcome, command) VALUES ('00000000-0000-4000-8000-00000000bbbb',$1,$2,'other',$3,'passed','x')", [NORTHLINE.id, r.id, id('sponsor')]); evidence.push('00000000-0000-4000-8000-00000000bbbb');
  await assert.rejects(decide(id('sponsor'), evidence), refused, 'someone who reported evidence'); await assert.rejects(decide(id('reviewer'), evidence.slice(1)), refused, 'evidence left out');
  await assert.rejects(decide(id('reviewer'), [null as unknown as string]), refused, 'no evidence, but a NULL'); await assert.rejects(decide(id('reviewer'), [...evidence, null as unknown as string]), refused, 'a NULL beside the evidence');
  const add = (reporter: string | null, kind: string, outcome: string, command: string | null) => sql('INSERT INTO release_evidence (id, tenant_id, release_id, kind, reported_by, outcome, command) VALUES (gen_random_uuid(),$1,$2,$3,$4,$5,$6)', [NORTHLINE.id, r.id, kind, reporter, outcome, command]);
  assert.equal((await add(null, 'database', 'recorded', null)).rowCount, 0, 'marked as seen by the platform'); assert.equal((await view(r.id)).evidence.length, evidence.length);
  await assert.rejects(sql("INSERT INTO release (id, tenant_id, commit_sha, summary, contract_hash, migrations, status, author_id, decided_by, decided_at, seen, seen_evidence, accepted_breaking) VALUES (gen_random_uuid(),$1,$2,'x',$3,'[]','approved',$4,$5,now(),'x','{}',false)", [NORTHLINE.id, commit(), HASH, id('operator'), id('reviewer')]), refused, 'approved from the start');
  assert.equal((await decide(id('reviewer'), evidence)).rowCount, 1, 'the control: a proper approval');
  assert.equal((await sql("UPDATE release SET status='proposed', decided_by=NULL, decided_at=NULL WHERE id=$1", [r.id])).rowCount, 0, 'opened again'); assert.equal((await view(r.id)).status, 'approved');
  await assert.rejects(add(id('operator'), 'other', 'passed', 'x'), refused, 'evidence after the decision');
});

test('the page opens on a real change that breaks callers', async () => {
  // Also when the running contract was approved, which would otherwise be compared with itself.
  await older(); const r = (await propose({ breakingStatement: 'Callers must ignore actions they do not know.' })).body; await checked(r.id); assert.equal((await approve(r.id, { acceptBreaking: true })).status, 200);
  const c = (await t.call(cookies.auditor!, 'GET', `${E}/comparison`)).body; assert.deepEqual([c.from.hash, c.to.hash], [sha(PINNED), HASH]);
  const waiting = c.findings.filter((f: { at: string }) => /status$/.test(f.at)); assert.ok(waiting.length === 3 && waiting.every((f: { values: { changed: string[] } }) => f.values.changed.includes('waiting')), 'the new status');
  assert.equal(c.routes.filter((x: { result: string }) => x.result === 'breaking').length, new Set(c.findings.filter((f: { level: string }) => f.level === 'breaking').map((f: { where: string }) => f.where)).size); assert.equal(c.routes.find((x: { where: string }) => x.where === `GET /api/v1${E}/releases`).result, 'added');
});

test('one commit has one open or approved release, and open candidates and evidence are limited for each person', async () => {
  const c = commit(), r = (await propose({ commit: c })).body; assert.deepEqual(answer(await propose({ commit: c })), [409, 'commit_listed']);
  await role('sponsor', 'operator'); const theirs = await post('sponsor', `/${r.id}/turn-down`); assert.deepEqual(answer(theirs), [403, 'not_author']); assert.deepEqual(await decisions(theirs), ['release.turn_down deny not_author']);
  const back = await post('operator', `/${r.id}/turn-down`); assert.deepEqual([back.status, back.body.status, back.body.decidedBy], [200, 'turned_down', 'Casey Lin']);
  assert.equal((await propose({ commit: c })).status, 201, 'a commit that was turned down can be proposed again');
  let last; for (let i = 0; i < 5; i++) last = await propose(); assert.deepEqual(answer(last!), [409, 'too_many_candidates']);
  const other = await propose({}, 'sponsor'); assert.equal(other.status, 201, 'nobody else is held up');
  for (let i = 0; i < 31; i++) last = await report(other.body.id, { kind: 'other', counts: null }); assert.deepEqual(answer(last!), [409, 'too_much_evidence']); assert.equal((await report(other.body.id, {}, 'sponsor')).status, 201);
  assert.equal((await post('reviewer', `/${other.body.id}/turn-down`)).status, 200); await role('sponsor', 'sponsor');
  for (const by of ['admin', 'sponsor', 'auditor']) assert.deepEqual(answer(await post(by, `/${other.body.id}/turn-down`)), [403, 'role_not_permitted'], by);
  assert.equal((await t.call(cookies.auditor!, 'GET', `${E}/releases`)).body.items.length, 7);
});

test('another organization sees nothing, and stored records cannot be rewritten', async () => {
  const r = (await propose()).body, harbor = await t.as('operator', HARBOR), outside = await t.as('reviewer', HARBOR);
  assert.deepEqual((await t.call(harbor, 'GET', `${E}/releases`)).body.items, []); assert.equal((await t.call(harbor, 'GET', `${E}/releases/${r.id}`)).status, 404);
  assert.equal((await t.call(harbor, 'POST', `${E}/releases/${r.id}/evidence`, TESTS)).status, 404); assert.equal((await t.call(outside, 'POST', `${E}/releases/${r.id}/turn-down`)).status, 404); assert.equal((await t.call(outside, 'POST', `${E}/releases/${r.id}/approve`, { seen: HASH, evidenceIds: [], acceptBreaking: true })).status, 404);
  const secret = JSON.stringify({ info: { version: 'theirs' } }); await t.owner.query('INSERT INTO api_contract VALUES ($1,$2,$3,$4)', [NORTHLINE.id, sha(secret), 'theirs', secret]);
  const missing = await t.call(harbor, 'GET', `${E}/comparison?from=${sha(secret)}`); assert.deepEqual(answer(missing), [404, 'not_found']); assert.equal((await t.call(cookies.operator!, 'GET', `${E}/comparison?from=${sha(secret)}`)).body.findings[0].level, 'not_checked');
  assert.equal((await t.call(cookies.operator!, 'GET', `${E}/releases/${NOWHERE}`)).status, 404);
  await assert.rejects(t.owner.query("UPDATE api_contract SET document='{}' WHERE hash=$1", [HASH]), /check/, 'a contract cannot differ from its hash');
  for (const sql of ["UPDATE release_evidence SET outcome='passed'", 'DELETE FROM release_evidence', "UPDATE release SET commit_sha=commit_sha", 'DELETE FROM release', "UPDATE api_contract SET version='2'", 'UPDATE schema_migration SET checksum=checksum']) await assert.rejects(withTenant(t.pool, NORTHLINE.id, tx => tx.query(sql)), /permission denied/, sql);
  await assert.rejects(t.workerPool.query('SELECT 1 FROM release'), /permission denied/);
});

test('while the platform is stopped, releases can be read and nothing else', async () => {
  const r = (await propose()).body; await checked(r.id); assert.equal((await t.call(cookies.admin!, 'POST', '/modules/governance/stop', { reason: 'A test of the switch' })).status, 200);
  try { for (const x of [await propose(), await report(r.id), await approve(r.id), await post('reviewer', `/${r.id}/turn-down`)]) assert.deepEqual(answer(x), [403, 'platform_stopped']); assert.equal((await view(r.id)).id, r.id); }
  finally { assert.equal((await t.call(cookies.reviewer!, 'POST', '/modules/governance/resume')).status, 200); }
});
