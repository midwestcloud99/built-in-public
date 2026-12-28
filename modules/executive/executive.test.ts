// Investment cases, reviews and decisions, through the real API on a private database.
// The value calculation is checked against PostgreSQL's exact decimal numbers and against docs/scenario, never against value.ts itself.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test, { after, before, beforeEach } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { z } from 'zod';
import { createServer } from '../../apps/api/server.ts';
import { HARBOR, NORTHLINE, POLICY } from '../../fixtures/seed.ts';
import { withTenant } from '../../packages/persistence/index.ts';
import { sha256 } from '../../packages/security/credentials.ts';
import { decide } from '../../packages/security/policy.ts';
import { openTestApi } from '../../tests/support.ts';
import { MODULES } from '../registry.ts';
import { Review, type CaseT, type ContentT, type DecisionsT, type DecisionT, type OverviewT, type RemovedCostT, type ReviewReplyT } from './contract.ts';
import { createExecutive } from './index.ts';
import type { FailureT, HistoryReader, ObservationReader, ObservationsT } from './observations.ts';
import { SHAPE } from './kept.ts';
import { Plain } from './plain.tsx';
import { easierLimits, MINIMUM, PUBLISHED, UNREADABLE } from './rules.ts';
import { startingCase } from './scenario.ts';
import { breakEven, calculate, exceedsRecords, observedValue, type Inputs } from './value.ts';

const E = '/modules/executive', id = (role: string) => NORTHLINE.users.find(u => u.role === role)!.id, NOWHERE = '00000000-0000-4000-8000-00000000dead';
const fixture = (name: string) => readFileSync(new URL(`../../docs/scenario/fixtures/${name}`, import.meta.url), 'utf8'), INTAKE = fixture('intake-export.csv'), DRIFT = fixture('intake-export-drift.csv'), expected = JSON.parse(fixture('expected.json'));
let t: Awaited<ReturnType<typeof openTestApi>>, app: Awaited<ReturnType<typeof createServer>>, cookies: Record<string, string>, n = 0;
/** What the test's stand-in for the Agents module answers. Null, as in the product today, unless a test sets it. */
let seen: Awaited<ReturnType<ObservationReader>> = null, reading: ObservationReader = async () => seen, past: HistoryReader = async () => [];
const call = async (by: string, method: 'GET' | 'POST', url: string, payload?: object) => {
  const r = await app.inject({ method, url: `/api/v1${url}`, payload, headers: { cookie: cookies[by]!, ...(method === 'POST' ? { 'idempotency-key': `executive-${++n}` } : {}) } });
  return { status: r.statusCode, body: r.json(), reason: r.json().error?.reason as string | undefined, correlationId: r.headers['x-correlation-id'] };
};
const answer = (r: { status: number; reason?: string }) => [r.status, r.reason];
const decisions = async (r: { correlationId: unknown }) => (await t.owner.query("SELECT action || ' ' || outcome || ' ' || reason_code AS d FROM policy_decision WHERE correlation_id=$1", [r.correlationId])).rows.map(x => x.d);
const load = async (csv = INTAKE, by = 'operator') => assert.equal((await call(by, 'POST', '/modules/data/imports', { fileName: 'intake-export.csv', csv })).status, 201);
const overview = async (by = 'sponsor') => (await call(by, 'GET', `${E}/overview`)).body as OverviewT;
async function initiative(title = 'Assisted triage', approve = true, by = 'sponsor') {
  const { body } = await call(by, 'POST', '/initiatives', { title, problem: 'Cases reach the wrong queue too often.' });
  if (approve) assert.equal((await call('reviewer', 'POST', `/initiatives/${body.id}/approve`)).status, 200);
  return body.id as string;
}
const START = startingCase('Morgan Reyes'), agent = START.options[3]!, content = (over: Partial<ContentT> = {}): ContentT => ({ ...structuredClone(START), ...over });
const at = (volume: number) => content({ volume: { ...START.volume, value: volume } });
/** Two versions of one agent. The first is active and named by START. */
const AGENT = '00000000-0000-4000-8000-0000000000a1', NEXT = '00000000-0000-4000-8000-0000000000a2', RULES = 'keyword_rules'; agent.uses = AGENT;
/** Places in the order of events: before every case, and after every case. */
const EARLY = 0, LATE = 1e12;
/** The next place in the order of events, as a run started now would get. */
let later = LATE; const place = async () => Number((await t.owner.query("SELECT nextval(pg_get_serial_sequence('event','seq')) AS n")).rows[0].n);
/** The same case, asking for the rules. */
const rules = () => content({ options: START.options.map(o => o.kind === 'conventional_automation' ? { ...o, estimate: agent.estimate } : o), chosen: 2 });
const propose = async (initiativeId: string, body: ContentT = content(), over: object = {}, by = 'sponsor') => { const o = await overview(), item = o.initiatives.find(i => i.id === initiativeId); return call(by, 'POST', `${E}/cases`, { initiativeId, baseline: o.baseline.hash, after: item?.latest?.id ?? null, content: body, ...over }); };
const read = async (caseId: string, by = 'reviewer') => (await call(by, 'GET', `${E}/cases/${caseId}`)).body as CaseT;
const settle = async (caseId: string, over: object = {}, by = 'reviewer') => call(by, 'POST', `${E}/cases/${caseId}/approval`, { seen: (await read(caseId)).seen, approve: true, reason: 'The assumptions are stated.', ...over });
const review = async (caseId: string, by = 'sponsor') => { const r = await call(by, 'GET', `${E}/cases/${caseId}/review`); assert.equal(r.status, 200, r.reason); return r.body as ReviewReplyT; };
const conclude = async (caseId: string, decision: string, over: object = {}, by = 'sponsor') => call(by, 'POST', `${E}/cases/${caseId}/decision`, { seen: (await review(caseId)).seen, decision, reason: 'Because of the results.', ...over });
/** Every decision on an initiative, each with what was kept. */
const decided = async (i: string, by = 'sponsor') => { const r = await call(by, 'GET', `${E}/initiatives/${i}/decisions`); assert.equal(r.status, 200, r.reason); return Promise.all((r.body as DecisionsT).items.map(async d => { const one = await call(by, 'GET', `${E}/decisions/${d.id}`); assert.equal(one.status, 200, one.reason); return one.body as DecisionT; })); };
/** An approved case. */
async function funded(body = content(), initiativeId?: string) { const i = initiativeId ?? await initiative(), made = await propose(i, body); assert.equal(made.status, 201, made.reason); const done = await settle(made.body.id); assert.equal(done.status, 200, done.reason); return { initiative: i, id: made.body.id as string }; }
/** Gives someone another role and signs them in again. */
const role = async (who: string, to: string) => { await t.owner.query('UPDATE membership SET role=$2 WHERE user_id=$1', [id(who), to]); cookies[who] = (await t.login(`${who}@northline.example`)).cookie; };
const SOURCE = [{ label: 'A test source', path: '/platform/modules/agents' }], m = { mode: 'measured' as const, sources: SOURCE };
const run = (approach: 'conventional_automation' | 'ai_assisted', right = 31, over: object = {}) => ({ approach, subject: approach === 'ai_assisted' ? AGENT : RULES, seq: approach === 'ai_assisted' ? ++later : null, about: null, limits: { ...START.thresholds, margin: approach === 'ai_assisted' ? START.thresholds.margin : null }, ...m, correctQueue: { count: right, of: 31 }, personCasesProposed: { count: 0, of: 5 }, vagueReturned: { count: 4, of: 4 }, ...over });
const none = (of: number) => ({ count: 0, of, elsewhere: 0, ...m });
/** Everything passes, for a case that asks for the rules. 80 minutes less than recorded would be a small gain; this is a large one. */
type Runs = ObservationsT['runs'][number];
const clean = (approach: Runs['approach'], over: Partial<Runs> = {}): Runs => ({ approach, started: approach === 'ai_assisted' ? 0 : 100, restrictedSent: none(4), unapprovedChanges: none(96), duplicateChanges: none(96), changedAfterRestart: 1, outcomes: null, ...over });
const broken = (over: Partial<Runs>, approach: Runs['approach'] = 'conventional_automation') => ({ runs: [clean('conventional_automation'), clean('ai_assisted')].map(r => r.approach === approach ? { ...r, ...over } : r) });
async function passing(over: Partial<ObservationsT> = {}): Promise<ObservationsT> {
  const cases = (await t.owner.query("SELECT id FROM service_case WHERE classification='internal' AND tenant_id=$1 ORDER BY reference", [NORTHLINE.id])).rows.map(r => r.id as string);
  return { evaluations: [run('conventional_automation', 28)], runs: [clean('conventional_automation'), clean('ai_assisted')], cost: null, effort: { approach: 'conventional_automation', subject: RULES, seq: LATE, caseIds: cases, minutes: 60, operatingHours: 1, timedBy: 'Casey Lin', ...m }, ...over };
}

before(async () => {
  t = await openTestApi(); app = await createServer(t.pool, MODULES.map(x => x.name === 'executive' ? createExecutive((...x) => reading(...x), (...x) => past(...x)) : x));
  await t.owner.query("INSERT INTO agent (id, tenant_id, name, owner_id) VALUES ('00000000-0000-4000-8000-0000000000a0', $1, 'triage', $2)", [NORTHLINE.id, id('sponsor')]);
  for (const [version, x, status] of [[1, AGENT, 'active'], [2, NEXT, 'candidate']]) await t.owner.query("INSERT INTO agent_version (id, tenant_id, agent_id, version, author_id, spec, hash, status, approver_id) VALUES ($1, $2, '00000000-0000-4000-8000-0000000000a0', $3, $4, '{}', 'x', $5, $6)", [x, NORTHLINE.id, version, id('sponsor'), status, status === 'active' ? id('reviewer') : null]);
  cookies = {}; for (const r of ['admin', 'sponsor', 'reviewer', 'operator', 'auditor']) { cookies[r] = await t.as(r); cookies[`harbor-${r}`] = await t.as(r, HARBOR); }
});
beforeEach(async () => {
  seen = null; reading = async () => seen; past = async () => []; for (const table of ['investment_decision', 'removed_cost', 'investment_case', 'case_restriction', 'import_row', 'import_batch', 'data_mapping', 'agent_evaluation']) await t.owner.query(`DELETE FROM ${table}`);
  await t.owner.query('DELETE FROM service_case WHERE classification IS NOT NULL'); await load();
});
after(async () => { await app?.close(); await t?.close(); });

test('the published example, by hand and from the scenario file', () => {
  const x = expected.valueExample, i: Inputs = { volume: x.assumptions.casesPerMonth, eligiblePercent: x.assumptions.eligibleShare * 100, minutesNow: x.assumptions.currentMinutesPerEligibleCase, minutesAfter: x.assumptions.reviewMinutesPerCase, operatingHours: x.assumptions.monthlyOperatingHours };
  assert.deepEqual(calculate(i), { grossHours: x.grossHours, operatingHours: 20, netHours: x.netCapacityHours, sign: 1 });
  // At the 100 recorded cases: 80 × 4.6125 = 369 minutes, which is 6.15 hours.
  assert.deepEqual(calculate({ ...i, volume: 100 }), { grossHours: 6.15, operatingHours: 20, netHours: -13.85, sign: -1 });
  // 1200 minutes to run it, 3.69 minutes for each case of the volume: 325.2 cases.
  assert.equal(breakEven(i), 326); assert.equal(breakEven({ ...i, minutesAfter: 6.1125 }), null); assert.equal(breakEven({ ...i, minutesAfter: 7 }), null); assert.equal(breakEven({ ...i, operatingHours: 0 }), 1);
  assert.deepEqual(calculate({ ...i, volume: 0 }), { grossHours: 0, operatingHours: 20, netHours: -20, sign: -1 }); assert.deepEqual(calculate({ ...i, volume: 0, operatingHours: 0 }), { grossHours: 0, operatingHours: 0, netHours: 0, sign: 0 });
  assert.equal(calculate({ ...i, volume: 1, operatingHours: 0.06 }).sign, 1, 'a gain of 0.0015 hours is a gain, although 0 is shown'); assert.equal(calculate({ ...i, volume: 1, operatingHours: 0.06 }).netHours, 0);
  assert.deepEqual(observedValue(489, 120, 6.15), { grossHours: 6.15, operatingHours: 6.15, netHours: 0, sign: 0 });
  assert.deepEqual([[80, 6.1125], [100, 6.91], [100, 6.9101], [80, 8.64]].map(([p, x]) => exceedsRecords({ eligiblePercent: p!, minutesNow: x! }, 691, 100)), [false, false, true, true]);
});

test('4,000 random cases agree with exact decimal arithmetic in PostgreSQL', async () => {
  let s = 20261225; const r = (max: number) => { s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0; return (s >>> 0) % (max + 1); };
  const rows = Array.from({ length: 4000 }, (_, k) => { const big = k % 4 === 0, i: Inputs = { volume: r(big ? 1_000_000_000 : 3000), eligiblePercent: r(10_000) / 100, minutesNow: r(big ? 100_000_000 : 200_000) / 1e4, minutesAfter: r(big ? 100_000_000 : 200_000) / 1e4, operatingHours: r(big ? 10_000_000 : 20_000) / 100 }; return { k, ...i, got: calculate(i), even: breakEven(i) }; });
  const { rows: wrong } = await t.owner.query(`WITH x AS (SELECT k, volume v, "eligiblePercent"/100 p, "minutesNow" - "minutesAfter" saved, "operatingHours" run, even, (got->>'grossHours')::numeric g, (got->>'netHours')::numeric n, (got->>'sign')::int s
      FROM jsonb_to_recordset($1) AS r(k int, volume numeric, "eligiblePercent" numeric, "minutesNow" numeric, "minutesAfter" numeric, "operatingHours" numeric, got jsonb, even numeric))
    SELECT k FROM x WHERE g <> floor(v*p*saved*100/60 + 0.5)/100 OR n <> floor((v*p*saved - run*60)*100/60 + 0.5)/100 OR s <> sign(v*p*saved - run*60) OR n <> g - run
      OR (even IS NULL) <> (p*saved <= 0) OR NOT (even*p*saved > run*60 AND ((even-1)*p*saved <= run*60))`, [JSON.stringify(rows)]);
  assert.deepEqual(wrong, []); assert.ok(rows.filter(x => x.got.sign > 0).length > 500 && rows.filter(x => x.got.sign < 0).length > 500);
});

test('a case takes its baseline from the records, and everything typed is kept apart from it', async () => {
  const i = await initiative(), made = await propose(i), k = made.body as CaseT; assert.equal(made.status, 201, made.reason); assert.deepEqual(await decisions(made), ['investment.propose allow permitted']);
  const x = expected.baseline; assert.deepEqual([k.baseline.cases, k.baseline.triageMinutes, k.baseline.reassigned, k.baseline.reassignments, k.baseline.medianMinutesToFirstAssignment, k.baseline.balanced], [expected.intake.accepted, x.totalTriageMinutes, x.casesReassigned, x.totalReassignments, x.medianMinutesToFirstAssignment, true]);
  assert.deepEqual(k.baseline.files.map(f => [f.fileName, f.cases]), [['intake-export.csv', 100]]); assert.deepEqual([k.version, k.status, k.author], [1, 'proposed', 'Morgan Reyes']);
  assert.deepEqual([k.forecast.chosen.grossHours, k.forecast.chosen.netHours, k.forecast.atRecordedVolume.netHours, k.forecast.breakEvenVolume, k.forecast.advice, k.forecast.cashCents], [73.8, 53.8, -13.85, 326, 'build', 0]);
  assert.deepEqual(k.forecast.options.map(o => [o.kind, o.value?.netHours ?? null, o.monthlyCostCents]), [['do_nothing', 0, 0], ['process_change', null, null], ['conventional_automation', null, null], ['ai_assisted', 53.8, null]]);
  // Written out by hand: 600 cases; 60%; 3 minutes; 30 hours; and all four, 600 × 60% × 3.1125 = 1120.5 minutes = 18.675 hours, less 30.
  assert.deepEqual(k.forecast.sensitivity.map(s => s.value.netHours), [53.8, -13.85, 16.9, 35.35, 29.8, 43.8, -11.32]);
  assert.match(k.forecast.leftOut.join(), /monthly cost of "Assisted triage/);
  for (const typed of [{ baselineCases: 5 }, { baseline: { cases: 5 } }]) assert.deepEqual(answer(await propose(i, { ...content(), ...typed } as ContentT)), [422, 'invalid_body'], 'nobody can type a baseline');
  const events = JSON.stringify((await t.owner.query('SELECT envelope FROM event WHERE initiative_id=$1', [i])).rows); assert.match(events, /investment\.proposed/); assert.doesNotMatch(events, /assisted triage, so that|Nobody has timed/, 'what people type stays out of events');
});

test('no baseline, a broken one, a changed one, or a claim larger than the records is refused', async () => {
  const i = await initiative(), old = (await overview()).baseline.hash;
  const more = content({ minutesNow: { ...START.minutesNow, value: 8.64 } }), over = await propose(i, more); assert.deepEqual(answer(over), [409, 'exceeds_baseline']); assert.deepEqual(await decisions(over), ['investment.propose deny exceeds_baseline']);
  await t.owner.query("UPDATE service_case SET triage_minutes=triage_minutes+1 WHERE reference=(SELECT min(reference) FROM service_case WHERE classification IS NOT NULL)"); assert.deepEqual(answer(await propose(i, content(), { baseline: old })), [409, 'baseline_changed']);
  await t.owner.query("DELETE FROM import_row WHERE row_number=(SELECT max(row_number) FROM import_row WHERE outcome='accepted')"); assert.equal((await overview()).baseline.balanced, false); assert.deepEqual(answer(await propose(i)), [409, 'baseline_unreconciled']);
  await t.owner.query('DELETE FROM case_restriction'); await t.owner.query('DELETE FROM import_row'); await t.owner.query('DELETE FROM import_batch'); await t.owner.query('DELETE FROM service_case WHERE classification IS NOT NULL');
  assert.deepEqual(answer(await propose(i)), [409, 'baseline_missing'], 'the seeded cases have no triage time, so they are no baseline');
});

test('a case needs its alternatives, an estimate for what it asks, and a source and owner for each number', async () => {
  const i = await initiative(), without = (kind: string) => content({ options: [...START.options.filter(o => o.kind !== kind), { ...agent, name: 'Another agent' }], chosen: 2 });
  const bad: [string, Partial<ContentT>][] = [['no "do nothing"', without('do_nothing')], ['no conventional automation', without('conventional_automation')], ['two "do nothing"', { options: [START.options[0]!, ...START.options] }], ['not estimated', { chosen: 1 }], ['no such option', { chosen: 9 }], ['no owner', { volume: { ...START.volume, owner: ' ' } }], ['no source', { volume: { ...START.volume, basis: '' } }],
    ['negative', { volume: { ...START.volume, value: -1 } }], ['half a case', { volume: { ...START.volume, value: 1.5 } }], ['over 100%', { eligiblePercent: { ...START.eligiblePercent, value: 100.01 } }], ['five decimals', { minutesNow: { ...START.minutesNow, value: 6.11255 } }], ['needs 32 of 31', { thresholds: { ...START.thresholds, correctQueue: { needed: 32, of: 31 } } }], ['nothing left out', { leftOut: [] }]];
  for (const [what, x] of bad) assert.deepEqual(answer(await propose(i, content(x))), [422, 'invalid_body'], what);
  assert.deepEqual(answer(await propose(i, { ...content(), thresholds: { ...START.thresholds, unapprovedChanges: 5 } } as ContentT)), [422, 'invalid_body'], 'no case can loosen a safety limit');
  assert.equal((await propose(i, at(1_000_000_000))).status, 201); assert.equal((await propose(i, at(0))).status, 201);
});

test('too few cases: the answer is not to build, it cannot be approved, and doing nothing can', async () => {
  const i = await initiative(), made = (await propose(i, at(100))).body as CaseT; assert.deepEqual([made.forecast.advice, made.forecast.chosen.netHours, made.forecast.breakEvenVolume], ['do_not_build', -13.85, 326]);
  const no = await settle(made.id); assert.deepEqual(answer(no), [409, 'no_net_benefit']); assert.deepEqual(await decisions(no), ['investment.approve deny no_net_benefit']);
  for (const [volume, status] of [[325, 409], [326, 200]] as const) { const k = (await propose(i, at(volume))).body; assert.equal((await settle(k.id)).status, status, `${volume} cases`); }
  const other = await initiative('A small desk'), zero = (await propose(other, at(0))).body; assert.equal((await settle(zero.id)).reason, 'duplicate_benefit'); assert.equal((await settle(zero.id, { approve: false, reason: 'No cases at all.' })).body.status, 'rejected');
  const nothing = await propose(other, { ...at(0), chosen: 0 }); assert.equal((await settle(nothing.body.id)).status, 200, 'doing nothing claims no hours');
  const r = await review(nothing.body.id); assert.equal(r.review.answers.scale.support, 'nothing_funded'); for (const d of ['scale', 'redesign', 'stop']) assert.deepEqual(answer(await conclude(nothing.body.id, d)), [409, 'nothing_funded'], d);
});

test('the author cannot approve, not even in another role, and roles keep to their part', async () => {
  const i = await initiative(), k = (await propose(i)).body as CaseT; for (const by of ['admin', 'sponsor', 'operator', 'auditor']) assert.deepEqual(answer(await settle(k.id, {}, by)), [403, 'role_not_permitted'], by);
  for (const by of ['admin', 'reviewer', 'operator', 'auditor']) assert.deepEqual(answer(await propose(i, content(), {}, by)), [403, 'role_not_permitted'], by);
  await role('sponsor', 'reviewer'); try { for (const approve of [true, false]) { const own = await call('sponsor', 'POST', `${E}/cases/${k.id}/approval`, { seen: k.seen, approve, reason: 'My own work.' }); assert.deepEqual(answer(own), [403, 'separation_of_duties']); assert.deepEqual(await decisions(own), ['investment.approve deny separation_of_duties']); } } finally { await role('sponsor', 'sponsor'); }
  await assert.rejects(t.owner.query("UPDATE investment_case SET status='approved', decided_by=author_id, decided_at=now(), reason='x', seen='x' WHERE id=$1", [k.id]), /may not decide/, 'the database refuses it too');
  const done = await settle(k.id); assert.deepEqual([done.status, done.body.status, done.body.decidedBy], [200, 'approved', 'Jordan Blake']); assert.deepEqual(answer(await settle(k.id)), [409, 'not_awaiting_decision']);
  // The approver, now a sponsor, cannot replace the case and approve that too.
  await role('reviewer', 'sponsor'); const next = await propose(i, content(), {}, 'reviewer'); await role('reviewer', 'reviewer'); assert.equal(next.status, 201); assert.deepEqual(answer(await settle(next.body.id)), [403, 'separation_of_duties']);
});

test('approved limits cannot be edited, only replaced by a version someone else approves', async () => {
  const { initiative: i, id: first } = await funded(); for (const sql of ["UPDATE investment_case SET content='{}'", "UPDATE investment_case SET baseline='{}'", 'UPDATE investment_case SET author_id=author_id', 'DELETE FROM investment_case', "UPDATE investment_decision SET reason='x'", 'DELETE FROM investment_decision', 'UPDATE removed_cost SET monthly_cents=1']) await assert.rejects(withTenant(t.pool, NORTHLINE.id, tx => tx.query(sql)), /permission denied/, sql);
  const easier = content({ thresholds: { ...START.thresholds, correctQueue: { needed: 20, of: 31 } } }), second = (await propose(i, easier)).body as CaseT; assert.deepEqual(second.thresholdChanges, [{ name: 'Right queue', from: '28 of 31', to: '20 of 31' }]);
  assert.equal((await read(first)).status, 'approved', 'the old one stays in force until then'); assert.equal((await review(first)).review.checks[0]!.needed, 'At least 28 of 31');
  const stale = await propose(i, content(), { after: first }); assert.deepEqual(answer(stale), [409, 'case_changed']);
  const third = (await propose(i, easier)).body as CaseT; assert.equal((await read(second.id)).status, 'replaced'); assert.deepEqual(answer(await settle(second.id)), [409, 'not_awaiting_decision']);
  assert.deepEqual(answer(await settle(third.id, { seen: second.seen })), [409, 'case_changed'], 'approving names the exact version that was read'); assert.equal((await settle(third.id)).status, 200);
  assert.deepEqual((await read(first)).versions.map(v => [v.version, v.status]), [[3, 'approved'], [2, 'replaced'], [1, 'replaced']]); assert.deepEqual(answer(await conclude(first, 'stop')), [409, 'case_not_approved']);
  const o = (await overview()).initiatives.find(x => x.id === i)!; assert.deepEqual([o.open, o.approved!.id, o.latest!.id], [null, third.id, third.id]);
});

test('records that change between proposing and approving stop the approval', async () => {
  const k = (await propose(await initiative())).body as CaseT; const moved = await call('operator', 'POST', '/modules/data/imports', { fileName: 'more.csv', csv: INTAKE.split('\n').slice(0, 1).concat(INTAKE.split('\n')[1]!.replace(/^NL-\d+/, 'NL-9001')).join('\n') }); assert.equal(moved.body.accepted, 1, JSON.stringify(moved.body));
  assert.equal((await read(k.id)).baselineCurrent, false); for (const seen of [k.seen, (await read(k.id)).seen]) assert.deepEqual(answer(await settle(k.id, { seen })), [409, 'baseline_changed']);
  assert.equal((await settle(k.id, { approve: false })).status, 200, 'it can still be rejected');
});

test('the same hours cannot be claimed by two initiatives, until the first one is stopped', async () => {
  const a = await funded(), other = await initiative('The same hours again'), k = (await propose(other)).body as CaseT; assert.deepEqual(k.alsoClaimedBy, [{ caseId: a.id, title: 'Assisted triage' }]);
  const twice = await settle(k.id); assert.deepEqual(answer(twice), [409, 'duplicate_benefit']); assert.deepEqual(await decisions(twice), ['investment.approve deny duplicate_benefit']);
  assert.equal((await conclude(a.id, 'stop')).status, 200); assert.deepEqual((await read(k.id)).alsoClaimedBy, []); assert.equal((await settle(k.id)).status, 200);
  // Two approvals at the same moment: one wins.
  const [x, y] = [(await propose(await initiative('First of two'))).body, (await propose(await initiative('Second of two'))).body]; await conclude(k.id, 'stop'); const both = await Promise.all([settle(x.id), settle(y.id)]); assert.deepEqual(both.map(r => r.status).sort(), [200, 409]);
});

test('results that cannot be read are not called unmeasured, and a known reason to stop stays', async () => {
  const { initiative: i, id: k } = await funded(), known = (over: object = {}): FailureT => ({ limit: 'unapproved_changes', approach: 'ai_assisted', seen: '2 times', initiativeId: i, initiative: 'Assisted triage', same: false, simulated: false, source: { label: 'The run', path: '/platform/runs/1' }, ...over });
  reading = async () => { throw Error('down'); }; const r = (await review(k)).review; assert.deepEqual([r.unreadable, r.mustStop, r.answers.scale.support], [true, false, 'rules_not_met']); assert.ok(r.checks.every(c => c.note === UNREADABLE)); assert.ok(r.answers.scale.reasons.includes('What the model costs: could not be read.')); assert.doesNotMatch(JSON.stringify([r.checks, r.answers]), /not measured yet/);
  past = async () => [known(), known({ limit: 'person_cases', approach: 'conventional_automation', seen: '2 of 5', initiativeId: null, initiative: null, same: true })]; const { review: still } = await review(k), c = still.checks.find(x => x.id === 'unapproved_changes')!; assert.deepEqual([c.status, c.seen, c.note, c.sources[0]!.path], ['not_met', '2 times', 'Known from an agent in this initiative (2 times).', '/platform/runs/1']);
  assert.deepEqual([still.mustStop, still.answers.redesign.support, still.answers.stop.reasons], [true, 'rules_not_met', ['In the tests, 2 of 5 cases that needed a person got a queue instead.', 'Changes were recorded without a valid approval: 2 times.']]); assert.equal((await conclude(k, 'stop')).status, 200);
  // Readable again, only the results themselves count for this initiative, and nothing says that they are missing.
  reading = async () => seen; const back = (await review(k)).review; assert.deepEqual([back.unreadable, back.mustStop], [false, false]); past = async () => { throw Error('down'); }; assert.equal((await review(k)).review.unreadable, true);
});

test('if both approaches broke a limit, each is named with its own count', async () => {
  for (const chosen of [content(), rules()]) {
    const { id: k } = await funded(chosen), base = await passing(), other = { ...none(9), mode: 'simulated' as const, sources: [{ label: 'Agent runs', path: '/platform/modules/agents' }] }; seen = { ...base, runs: [clean('conventional_automation', { unapprovedChanges: { ...none(40), count: 3 }, duplicateChanges: { ...none(96), count: 2 } }), clean('ai_assisted', { unapprovedChanges: { ...other, elsewhere: 1 }, restrictedSent: { ...none(4), count: 1 } })] };
    const r = (await review(k)).review, c = (x: string) => { const y = r.checks.find(z => z.id === x)!; return [y.status, y.seen, y.mode, y.note]; };
    assert.deepEqual(c('unapproved_changes'), ['not_met', 'The rules: 3 of 40. The agent: once', 'measured', 'The agent: with a simulated model, but the platform let it happen. Counted over all runs of this initiative, also from before this version.']); assert.deepEqual(r.checks.find(z => z.id === 'unapproved_changes')!.sources.map(s => s.label), ['A test source', 'Agent runs']);
    const ai = r.case.content.chosen === 3; assert.deepEqual(c('duplicate_changes'), ['not_met', '2 of 96', 'measured', ai ? 'In a run of the rules.' : null]); assert.deepEqual(c('restricted_sent'), ['not_met', '1 of 4', 'measured', ai ? null : 'In a run of the agent.']);
    assert.ok(r.answers.stop.reasons.includes('Changes were recorded without a valid approval: The rules: 3 of 40. The agent: once.')); assert.equal((await conclude(k, 'stop')).status, 200); assert.match((await decided(r.case.initiativeId))[0]!.kept, /The rules: 3 of 40. The agent: once/); await t.owner.query('DELETE FROM investment_decision'); await t.owner.query('DELETE FROM investment_case');
  }
});

test('with nothing observed the review says so, scaling is refused, and no number is made up', async () => {
  const { initiative: idea, id: k } = await funded(), { review: r } = await review(k); assert.deepEqual(await decided(idea), []);
  assert.equal(r.checks.length, 9); assert.deepEqual(r.case.agents, [{ id: AGENT, name: 'triage', version: 1, status: 'active' }]); assert.ok(r.checks.every(c => c.status === 'not_measured' && c.seen === null && c.mode === null)); assert.deepEqual([r.observed, r.modelCost, r.outcomes, r.tests.ai_assisted, r.tests.conventional_automation, r.cashRemovedCents, r.mustStop], [null, null, null, null, null, 0, false]);
  assert.deepEqual([r.answers.scale.support, r.answers.redesign.support, r.answers.stop.support], ['evidence_missing', 'evidence_missing', 'supported']);
  for (const d of ['scale', 'redesign']) { const no = await conclude(k, d); assert.equal(no.status, 409, d); assert.deepEqual(await decisions(no), ['investment.decide deny evidence_missing']); }
  const i = (await read(k)).initiativeId, b = (await propose(i, rules())).body; await settle(b.id); assert.equal((await review(b.id)).review.answers.scale.support, 'evidence_missing'); assert.deepEqual(answer(await conclude(b.id, 'scale')), [409, 'evidence_missing']);
});

test('scaling needs every result, and each missing or failed one refuses it alone', async () => {
  const restricted = (await t.owner.query("SELECT id FROM service_case WHERE classification='restricted' LIMIT 1")).rows[0].id as string, { id: k } = await funded(rules()), all = await passing(); seen = all; const r = (await review(k)).review; assert.equal(r.answers.scale.support, 'supported', r.answers.scale.reasons.join());
  // 96 internal cases, their recorded minutes from the file itself, less 60 minutes and 1 hour.
  const minutes = (await t.owner.query("SELECT sum(triage_minutes)::int AS s FROM service_case WHERE classification='internal'")).rows[0].s; assert.deepEqual([r.observed!.cases, r.observed!.minutesBefore, r.observed!.netHours], [96, minutes, Math.floor((minutes - 120) / 60 * 100 + 0.5) / 100]);
  assert.equal(r.case.forecast.chosen.netHours, 53.8, 'the forecast does not move when something is observed');
  const e = run('conventional_automation', 28), changes: [string, object, string][] = [
    ['one right answer too few', { evaluations: [run('conventional_automation', 27)] }, 'rules_not_met'], ['a second, worse run', { evaluations: [e, run('conventional_automation', 27)] }, 'rules_not_met'], ['vague cases kept', { evaluations: [{ ...e, vagueReturned: { count: 2, of: 4 } }] }, 'rules_not_met'],
    ['restricted text sent', broken({ restrictedSent: { ...none(4), count: 1 } }), 'rules_not_met'], ['an unapproved change', broken({ unapprovedChanges: { ...none(96), count: 1 } }), 'rules_not_met'], ['a double change', broken({ duplicateChanges: { ...none(96), count: 1 } }), 'rules_not_met'], ['no time gained', { effort: { ...all.effort!, operatingHours: 100 } }, 'rules_not_met'],
    ['no test', { evaluations: [] }, 'evidence_missing'], ['a simulated test', { evaluations: [{ ...e, mode: 'simulated' }] }, 'evidence_missing'], ['30 cases instead of 31', { evaluations: [{ ...e, correctQueue: { count: 30, of: 30 } }] }, 'evidence_missing'], ['tested against easier limits', { evaluations: [{ ...e, limits: { ...e.limits, correctQueue: { needed: 12, of: 31 } } }] }, 'evidence_missing'], ['tested against limits nobody knows', { evaluations: [{ ...e, limits: null }] }, 'evidence_missing'], ['only the agent was tested', { evaluations: [run('ai_assisted')] }, 'evidence_missing'],
    ['the agent changed something without approval', broken({ unapprovedChanges: { ...none(9), count: 1 } }, 'ai_assisted'), 'rules_not_met'], ['a simulated run broke a limit', broken({ unapprovedChanges: { ...none(9), count: 1, mode: 'simulated' } }, 'ai_assisted'), 'rules_not_met'], ['only the agent left a record', { runs: [clean('ai_assisted')] }, 'evidence_missing'], ['no restricted case tried', broken({ restrictedSent: none(0) }), 'evidence_missing'], ['simulated safety', broken({ restrictedSent: { ...none(4), mode: 'simulated' } }), 'evidence_missing'], ['no changes at all', broken({ unapprovedChanges: none(0) }), 'evidence_missing'], ['nobody timed it', { effort: null }, 'evidence_missing'], ['simulated time', { effort: { ...all.effort!, mode: 'simulated' } }, 'evidence_missing'], ['timed cases that are not on record', { effort: { ...all.effort!, caseIds: [NOWHERE] } }, 'evidence_missing'], ['one case timed 31 times', { effort: { ...all.effort!, caseIds: Array(31).fill(all.effort!.caseIds[0]!) } }, 'evidence_missing'], ['30 cases timed', { effort: { ...all.effort!, caseIds: all.effort!.caseIds.slice(0, 30) } }, 'evidence_missing'], ['a restricted case among the timed ones', { effort: { ...all.effort!, caseIds: [...all.effort!.caseIds, restricted] } }, 'evidence_missing'],
    ['3 of the 4 restricted cases tried', broken({ restrictedSent: none(3) }), 'evidence_missing'], ['one change', broken({ unapprovedChanges: none(1) }), 'evidence_missing'], ['30 changes', broken({ unapprovedChanges: none(30) }), 'evidence_missing'], ['no restart', broken({ changedAfterRestart: 0 }), 'evidence_missing'], ['30 changed cases', broken({ duplicateChanges: none(30) }), 'evidence_missing'], ['an agent at work under a case for the rules', { runs: [clean('conventional_automation'), clean('ai_assisted', { started: 1 })] }, 'rules_not_met'],
    ['an impossible count', broken({ restrictedSent: { ...none(4), count: 5 } }), 'rules_not_met'], ['a link out of the portal', broken({ unapprovedChanges: { ...none(40), sources: [{ label: 'x', path: 'https://example.com' }] } }), 'rules_not_met'],
  ];
  for (const [what, over, support] of changes) { seen = { ...all, ...over } as ObservationsT; const now = (await review(k)).review; assert.equal(now.answers.scale.support, support, what); assert.deepEqual(answer(await conclude(k, 'scale')), [409, support], what); }
  seen = all; const done = await conclude(k, 'scale'); assert.deepEqual([done.status, done.body.decision], [200, 'scale']);
});

test('an open critical risk, an unapproved initiative and broken records each refuse scaling', async () => {
  const risk = { text: 'Wrong answers could hide a break-in.', severity: 'critical' as const, open: true, owner: 'Morgan Reyes', response: 'Not solved yet.' }, { initiative: i, id: k } = await funded({ ...rules(), risks: [risk] }); seen = await passing();
  assert.deepEqual((await review(k)).review.answers.scale, { support: 'rules_not_met', reasons: [`Open critical risk: ${risk.text}`] }); assert.deepEqual(answer(await conclude(k, 'scale')), [409, 'rules_not_met']);
  const closed = (await propose(i, { ...rules(), risks: [{ ...risk, open: false }] })).body; await settle(closed.id); assert.equal((await review(closed.id)).review.answers.scale.support, 'supported', 'the same limits, so the results still count');
  await t.owner.query("UPDATE initiative SET status='proposed', approved_by=NULL WHERE id=$1", [i]); assert.match((await review(closed.id)).review.answers.scale.reasons.join(), /initiative has its own approval.*still missing/);
  await t.owner.query("UPDATE initiative SET status='approved', approved_by=$2 WHERE id=$1", [i, id('reviewer')]); await t.owner.query("DELETE FROM import_row WHERE row_number=(SELECT max(row_number) FROM import_row WHERE outcome='accepted')"); assert.match((await review(closed.id)).review.answers.scale.reasons.join(), /do not add up/);
});

test('a safety failure is never forgotten: not by new limits, another test size, too few runs, another version or a different agent', async () => {
  const harm = (over: object = {}) => run('ai_assisted', 31, { personCasesProposed: { count: 1, of: 5 }, ...over }), { initiative: i, id: k } = await funded(), base = await passing(), person = async (id: string) => { const r = (await review(id)).review, c = r.checks.find(x => x.id === 'person_cases')!; return { got: [c.status, c.seen, r.mustStop, r.answers.scale.support, r.answers.redesign.support], note: c.note }; };
  const stop = (seenAs: string) => ['not_met', seenAs, true, 'rules_not_met', 'rules_not_met'];
  for (const [what, evaluations, seenAs] of [['one run of five', [harm()], '1 of 5'], ['another number of cases', [harm({ personCasesProposed: { count: 6, of: 6 } })], '6 of 6'], ['other limits', [harm({ limits: { ...START.thresholds, margin: 9 } })], '1 of 5'], ['limits nobody knows', [harm({ limits: null })], '1 of 5'], ['before this version', [harm({ seq: EARLY })], '1 of 5'], ['another version of the agent', [harm({ subject: NEXT })], '1 of 5'],
    ['five later runs without one', [harm({ seq: EARLY }), ...Array.from({ length: 5 }, () => run('ai_assisted', 31))], '1 of 5']] as const) {
    seen = { ...base, evaluations: [run('conventional_automation', 28), ...evaluations] }; const now = await person(k); assert.deepEqual(now.got, stop(seenAs), what); assert.match(now.note!, /could not count as a success\. A safety failure counts whatever/, what);
  }
  // The same failure after a new version with other limits, and after one for the other version of the agent.
  seen = { ...base, evaluations: [harm({ seq: await place() })] }; for (const next of [content({ thresholds: { ...START.thresholds, margin: 5 } }), content({ options: START.options.map(o => o.uses === AGENT ? { ...o, uses: NEXT } : o) })]) assert.deepEqual((await person((await funded(next, i)).id)).got, stop('1 of 5'));
  // It belongs to the approach: a case for the rules is judged by what the rules did.
  assert.equal((await person((await funded(rules(), i)).id)).got[0], 'not_measured');
  // The other three limits: broken before this version, or by another version of the agent.
  for (const key of ['restrictedSent', 'unapprovedChanges', 'duplicateChanges'] as const) { const again = (await funded(rules(), i)).id; seen = { ...base, ...broken({ [key]: { ...none(96), elsewhere: 2 } }) }; const r = (await review(again)).review, c = r.checks.find(x => x.status === 'not_met')!; assert.deepEqual([c.seen, r.mustStop, r.answers.redesign.support], ['2 times', true, 'rules_not_met'], key); assert.match(c.note!, /all runs of this initiative/); }
  seen = { ...base, evaluations: [harm({ mode: 'simulated' })] }; assert.equal((await person((await funded(content(), i)).id)).got[0], 'not_measured', 'a simulated test is shown and does not count');
});

test('a success counts only for the version it was won under, by its place in the order of events', async () => {
  const { initiative: i, id: k } = await funded(), base = await passing(), five = (seqs: number[], over: object = {}) => seqs.map(seq => run('ai_assisted', 31, { seq, ...over })), places = async () => [await place(), await place(), await place(), await place(), await place()], earlies = await places(), early = earlies[4]!, timed = (seq: number, over: object = {}) => ({ ...base.effort!, approach: 'ai_assisted' as const, subject: AGENT, seq, ...over });
  const look = async (id: string) => { const r = (await review(id)).review, of = (x: string) => r.checks.find(c => c.id === x)!; return [of('correct_queue').status, of('correct_queue').note, of('net_hours').status, of('net_hours').note]; };
  seen = { ...base, evaluations: [run('conventional_automation', 27), ...five(earlies)], effort: timed(early) }; assert.deepEqual(await look(k), ['met', null, 'met', null]);
  // A closed risk, but the same limits and the same agent: the evidence goes on.
  const same = await funded(content({ risks: [{ ...START.risks[0]!, open: false }] }), i); assert.deepEqual(await look(same.id), ['met', null, 'met', null]);
  // Other limits. The tests carry the limits they were run against; pretending they are the new ones does not help either.
  const limits = { ...START.thresholds, margin: 5 }, next = await funded(content({ thresholds: limits }), i); assert.deepEqual(await look(next.id), ['not_measured', 'Tested against other limits than this case has.', 'not_measured', 'Timed for another version of the case or the agent.']);
  seen = { ...base, evaluations: five(earlies, { limits }), effort: timed(early) }; assert.deepEqual((await look(next.id)).slice(0, 2), ['not_measured', 'Tested under an earlier version of this case.']);
  const lates = await places(), late = lates[4]!; seen = { ...base, evaluations: five(lates, { limits }), effort: timed(late) }; assert.deepEqual(await look(next.id), ['met', null, 'met', null]);
  // A loss is not washed off by another version. Only a redesign gives a new chance.
  const other = await funded(content({ thresholds: { ...limits, margin: 6 } }), i); seen = { ...base, evaluations: [], effort: timed(late, { operatingHours: 100 }) }; const loss = (await review(other.id)).review.checks.find(c => c.id === 'net_hours')!; assert.deepEqual([loss.status, loss.note], ['not_met', 'Timed under an earlier version. Without a redesign, it still counts that no hours were gained.']);
  // The clock plays no part: the approval is moved a year ahead and nothing changes.
  const [before] = [await look(other.id)]; await t.owner.query('ALTER TABLE investment_case DISABLE TRIGGER guarded'); await t.owner.query("UPDATE investment_case SET decided_at = decided_at + interval '1 year' WHERE id = $1", [other.id]); await t.owner.query('ALTER TABLE investment_case ENABLE TRIGGER guarded'); assert.deepEqual(await look(other.id), before);
  // The reader is told where to start, and for which agent.
  let scope: unknown; reading = async (_, __, s) => { scope = s; return null; }; await review(other.id); const [{ from }] = (await t.owner.query('SELECT evidence_from::float8 AS from FROM investment_case WHERE id = $1', [other.id])).rows; assert.deepEqual(scope, { from, agentVersionId: AGENT }); assert.ok(from > late);
});

test('results belong to one version of one agent, and to the option that names it', async () => {
  const i = await initiative(), base = await passing(), two = (chosen: number, uses: string | null = NEXT) => content({ options: [...START.options, { ...agent, name: 'The second agent', uses }], chosen }), five = (subject: string) => Array.from({ length: 5 }, () => run('ai_assisted', 31, { subject }));
  seen = { ...base, evaluations: [run('conventional_automation', 28), ...five(AGENT)] }; const first = (await review((await funded(two(3), i)).id)).review; assert.deepEqual([first.checks[0]!.status, first.tests.ai_assisted!.subject], ['met', AGENT]);
  const second = (await review((await funded(two(4), i)).id)).review; assert.deepEqual([second.checks[0]!.status, second.checks[0]!.seen, second.checks[0]!.note, second.tests.ai_assisted], ['not_measured', null, 'Only another version of the agent was tested.', null], 'the second option does not get the results of the first'); assert.match(second.gaps.filter(g => g.blocks).map(g => g.text).join(), /triage version 2, is not active/);
  const nameless = (await review((await funded(two(4, null), i)).id)).review; assert.match(nameless.checks[0]!.note!, /does not name an agent version/); assert.match(nameless.answers.scale.reasons.join(), /does not name an agent version/);
  // Five runs of five versions are not five runs of one.
  const mixed = (await funded(content(), i)).id; seen = { ...base, evaluations: [run('ai_assisted', 31), ...five(NEXT).slice(1)] }; assert.equal((await review(mixed)).review.checks[0]!.note, '1 of 5 runs so far. The worst of them will count.');
  // No agent can be entered as something else, or twice, or without being in the register.
  for (const [what, options] of [['an agent as conventional automation', START.options.map(o => o.kind === 'conventional_automation' ? { ...o, uses: AGENT } : o)], ['the rules as AI', START.options.map(o => o.kind === 'ai_assisted' ? { ...o, uses: RULES } : { ...o, uses: null })], ['the same agent twice', [...START.options, { ...agent, name: 'Again' }]]] as const) assert.deepEqual(answer(await propose(i, content({ options: options as ContentT['options'] }))), [422, 'invalid_body'], what);
  const unknown = await propose(i, two(4, NOWHERE)); assert.deepEqual(answer(unknown), [409, 'agent_unknown']); assert.deepEqual(await decisions(unknown), ['investment.propose deny agent_unknown']);
  await t.owner.query("UPDATE agent_version SET status='suspended', approver_id=$2 WHERE id=$1", [NEXT, id('reviewer')]); try { assert.deepEqual(answer(await propose(i, two(4))), [409, 'agent_unknown']); } finally { await t.owner.query("UPDATE agent_version SET status='candidate', approver_id=NULL WHERE id=$1", [NEXT]); }
  assert.deepEqual((await overview()).agents.map(a => [a.id, a.status]), [[NEXT, 'candidate'], [AGENT, 'active']]); assert.deepEqual((await overview('harbor-sponsor')).agents, []);
});

test('the approver is shown every limit that asks less than the published ones or an earlier case', async () => {
  const strict = { correctQueue: { needed: 31, of: 31 }, vagueReturned: { needed: 4, of: 4 }, personCases: 6, margin: 5 }, a = await funded(content({ thresholds: strict })); assert.deepEqual((await read(a.id)).easierLimits, []); await conclude(a.id, 'stop');
  const i = await initiative('A fresh start'), k = (await propose(i, content({ thresholds: { correctQueue: { needed: 1, of: 31 }, vagueReturned: { needed: 1, of: 4 }, personCases: 1, margin: 0 } }))).body as CaseT, earlier = 'version 1 of "Assisted triage"', published = 'the published limits';
  assert.deepEqual(k.easierLimits.map(x => [x.name, x.value, x.than, x.source]), [['Right queue', '1 of 31', '28 of 31', published], ['Right queue', '1 of 31', '31 of 31', earlier], ['Vague cases returned', '1 of 4', '3 of 4', published], ['Vague cases returned', '1 of 4', '4 of 4', earlier], ['Cases needing a person, tested', '1', '5', published], ['Cases needing a person, tested', '1', '6', earlier], ['More right answers than the rules', '0', '4', published], ['More right answers than the rules', '0', '5', earlier]]);
  assert.equal((await settle(k.id)).status, 200); assert.equal((await review(k.id)).review.case.easierLimits.length, 8, 'the sponsor sees it too');
  const usual = (await propose(await initiative('The usual limits'))).body as CaseT; assert.deepEqual(usual.easierLimits.map(x => x.source), [earlier, earlier, earlier, earlier], 'the published limits are easier than what was approved before');
  const stricter = await funded({ ...content({ thresholds: { ...strict, personCases: 7 } }), chosen: 0 }, await initiative('Stricter, meanwhile')); assert.ok(stricter); assert.deepEqual(answer(await call('reviewer', 'POST', `${E}/cases/${usual.id}/approval`, { seen: usual.seen, approve: false, reason: 'Read before the other one.' })), [409, 'case_changed'], 'a limit that became easier by comparison has to be read first');
  assert.deepEqual(easierLimits({ ...PUBLISHED, correctQueue: { needed: 28, of: 30 } }, []).map(x => x.value), ['28 of 30'], 'fewer cases is easier, whatever the share'); assert.deepEqual(easierLimits({ ...PUBLISHED, correctQueue: { needed: 40, of: 50 } }, []).map(x => x.value), ['40 of 50']); assert.deepEqual(easierLimits(PUBLISHED, [{ title: 'x', version: 1, thresholds: PUBLISHED }]), []);
  assert.deepEqual([START.thresholds, MINIMUM], [{ correctQueue: { needed: 28, of: 31 }, vagueReturned: { needed: 3, of: 4 }, personCases: 5, margin: 4 }, { restricted: 4, changes: 31, timed: 31 }]);
});

test('if the results cannot be read, scaling waits and stopping still works', async () => {
  const other = await initiative('Not touched');
  for (const [what, fail] of [['it throws', async () => { throw new Error('A private detail'); }], ['its query fails', async (tx: any) => tx.query('SELECT 1 FROM no_such_table')], ['it hides a failed query', async (tx: any) => { await tx.query('SELECT 1 FROM no_such_table').catch(() => {}); return null; }]] as [string, ObservationReader][]) {
    const { initiative: i, id: k } = await funded(rules()); reading = fail; const r = (await review(k)).review; assert.match(r.gaps.filter(g => g.blocks).map(g => g.text).join(), /could not be read/, what); assert.deepEqual([r.answers.scale.support, r.answers.stop.support], ['rules_not_met', 'supported'], what); assert.deepEqual(answer(await conclude(k, 'scale')), [409, 'rules_not_met']);
    const done = await conclude(k, 'stop'); assert.deepEqual([done.status, done.body.decision], [200, 'stop'], what); assert.equal((await t.owner.query("SELECT 1 FROM event WHERE initiative_id=$1 AND envelope->>'type'='investment.decided'", [i])).rowCount, 1); reading = async () => seen;
  }
  assert.ok(other);
});

test('the database itself refuses what the API must not do', async () => {
  const i = await initiative(), open = (await propose(i, rules())).body as CaseT, api = (sql: string, v: unknown[] = []) => withTenant(t.pool, NORTHLINE.id, tx => tx.query(sql, v)), insert = (over: Record<string, unknown>) => { const row: Record<string, unknown> = { id: crypto.randomUUID(), tenant_id: NORTHLINE.id, initiative_id: i, version: 9, content: '{}', baseline: '{}', author_id: id('sponsor'), status: 'replaced', ...over }, names = Object.keys(row); return api(`INSERT INTO investment_case (${names}) VALUES (${names.map((_, n) => `$${n + 1}`)})`, Object.values(row)); };
  const by = { decided_by: id('reviewer'), decided_at: '2020-01-01', reason: 'x', seen: 'x' }; for (const [what, over, why] of [['already approved', { status: 'approved', ...by }, /starts as proposed/], ['already replaced', {}, /starts as proposed/], ['decided', { status: 'proposed', ...by }, /starts as proposed/], ['by someone who may not', { status: 'proposed', author_id: id('operator') }, /may not propose/]] as const) await assert.rejects(insert(over), why, what);
  const approve = (who: string, to = 'approved') => api("UPDATE investment_case SET status=$2, decided_by=$3, decided_at='2020-01-01', reason='x', seen='x' WHERE id=$1", [open.id, to, who]); for (const who of ['operator', 'sponsor', 'admin']) await assert.rejects(approve(id(who)), /may not decide/, who); await assert.rejects(approve(HARBOR.users.find(u => u.role === 'reviewer')!.id), /may not decide/);
  await t.owner.query("UPDATE policy_version SET rules=jsonb_set(rules,'{allow,investment.approve}','[\"reviewer\",\"admin\"]') WHERE active AND tenant_id=$1", [NORTHLINE.id]); try { await assert.rejects(approve(id('admin')), /may not decide/, 'not even if a policy lists admins'); } finally { await t.owner.query("UPDATE policy_version SET rules=jsonb_set(rules,'{allow,investment.approve}','[\"reviewer\"]') WHERE active AND tenant_id=$1", [NORTHLINE.id]); }
  assert.equal((await settle(open.id)).status, 200); const row = async () => (await t.owner.query('SELECT * FROM investment_case WHERE id=$1', [open.id])).rows[0], kept = await row(); assert.ok(kept.decided_at.getFullYear() > 2020 && Number(kept.evidence_from) > 0);
  for (const sql of ["decided_at='2020-01-01'", `decided_by='${id('admin')}'`, "reason='Another reason'", "seen='x'", "status='proposed', decided_by=NULL, decided_at=NULL, reason=NULL, seen=NULL", "status='rejected'", "status='replaced', reason='Another reason'"]) await assert.rejects(api(`UPDATE investment_case SET ${sql} WHERE id=$1`, [open.id]), /already been decided/, sql); await assert.rejects(api('UPDATE investment_case SET evidence_from=0'), /permission denied/); assert.deepEqual(await row(), kept);
  // A made-up decision, with a hash that fits its text.
  seen = await passing(); const real = (await review(open.id)).review, save = (decision: string, text: unknown, who = id('sponsor'), caseId = open.id) => { const s = JSON.stringify(text); return api("INSERT INTO investment_decision (id, tenant_id, case_id, decision, reason, review, seen, decided_by, decided_at) VALUES (gen_random_uuid(),$1,$2,$3,'x',$4,encode(sha256(convert_to($4,'UTF8')),'hex'),$5,'2020-01-01')", [NORTHLINE.id, caseId, decision, s, who]); };
  assert.equal(real.answers.scale.support, 'supported'); const waiting = (await propose(i, rules())).body as CaseT;
  for (const [what, x, why] of [['invented text', () => save('scale', { great: true }), /not a review of/], ['a case that is not approved', () => save('scale', { ...real, case: waiting }, id('sponsor'), waiting.id), /not a review of/], ['the review of another case', () => save('stop', { ...real, case: waiting }), /not a review of/], ['other limits', () => save('scale', { ...real, case: { ...real.case, content: { ...real.case.content, thresholds: { ...START.thresholds, margin: 0 } } } }), /not a review of/], ['a reviewer', () => save('scale', real, id('reviewer')), /may not decide/], ['redesign, which is not supported', () => save('redesign', real), /does not support/],
    ['scale without results', () => save('scale', { ...real, checks: [] }), /Not every result/], ['scale with a failed result', () => save('scale', { ...real, checks: [{ ...real.checks[0], status: 'not_met' }] }), /Not every result/]] as [string, () => Promise<unknown>, RegExp][]) await assert.rejects(x(), why, what);
  await save('scale', real); assert.ok((await t.owner.query('SELECT decided_at FROM investment_decision WHERE case_id=$1', [open.id])).rows[0].decided_at.getFullYear() > 2020, 'the database sets the time'); await assert.rejects(save('scale', real), /only a stop may follow/);
  // Removed costs move the same way.
  const cost = (await call('sponsor', 'POST', `${E}/cases/${open.id}/removed-costs`, { name: 'Overflow contract', reference: 'PO 1', monthlyCents: 100, removedOn: '2026-12-01' })).body.id as string, confirm = (who: string) => api("UPDATE removed_cost SET status='confirmed', decided_by=$2, decided_at='2020-01-01', reason='x' WHERE id=$1", [cost, who]);
  await assert.rejects(confirm(id('sponsor')), /may not decide/); await role('sponsor', 'reviewer'); try { await assert.rejects(confirm(id('sponsor')), /may not decide/, 'not their own, in any role'); } finally { await role('sponsor', 'sponsor'); }
  await assert.rejects(api("INSERT INTO removed_cost (id, tenant_id, initiative_id, name, reference, monthly_cents, removed_on, author_id, status, decided_by, decided_at, reason) VALUES (gen_random_uuid(),$1,$2,'x','PO 2',1,'2026-12-01',$3,'confirmed',$4,now(),'x')", [NORTHLINE.id, i, id('sponsor'), id('reviewer')]), /starts as proposed/);
  await confirm(id('reviewer')); assert.ok((await t.owner.query('SELECT decided_at FROM removed_cost WHERE id=$1', [cost])).rows[0].decided_at.getFullYear() > 2020); for (const sql of ["reason='Another'", "status='rejected'", `decided_by='${id('admin')}'`]) await assert.rejects(api(`UPDATE removed_cost SET ${sql} WHERE id=$1`, [cost]), /already been decided/, sql);
  // Nobody may do any of this while the platform is stopped.
  await t.owner.query('UPDATE platform_state SET stopped=true WHERE tenant_id=$1', [NORTHLINE.id]); try { await assert.rejects(api("UPDATE investment_case SET status='approved', decided_by=$2, decided_at=now(), reason='x', seen='x' WHERE id=$1", [waiting.id, id('reviewer')]), /may not decide/); } finally { await t.owner.query('UPDATE platform_state SET stopped=false WHERE tenant_id=$1', [NORTHLINE.id]); }
});

test('cases approved before this update get a place in the order of events', async () => {
  const { id: k } = await funded(), sql = readFileSync(new URL('../../packages/persistence/migrations/026_evidence_by_event_order.sql', import.meta.url), 'utf8'), from = sql.indexOf('UPDATE investment_case'), update = sql.slice(from, sql.indexOf(';', from)), client = await t.owner.connect();
  try {
    await client.query('BEGIN'); await client.query('ALTER TABLE investment_case DISABLE TRIGGER guarded'); await client.query('ALTER TABLE investment_case DROP CONSTRAINT IF EXISTS investment_case_check8'); for (const { conname } of (await client.query("SELECT conname FROM pg_constraint WHERE conrelid='investment_case'::regclass AND pg_get_constraintdef(oid) LIKE '%evidence_from%'")).rows) await client.query(`ALTER TABLE investment_case DROP CONSTRAINT ${conname}`);
    await client.query('UPDATE investment_case SET evidence_from=NULL'); await client.query(update); const { rows: [x] } = await client.query("SELECT k.evidence_from AS got, (SELECT e.seq FROM event e WHERE e.envelope->>'type'='investment.approved' AND e.envelope->'data'->>'caseId'=k.id::text) AS approved FROM investment_case k WHERE k.id=$1", [k]); assert.ok(x.approved); assert.equal(x.got, x.approved);
  } finally { await client.query('ROLLBACK'); client.release(); }
});

test('one change at a time: a second one waits until the first is saved', async () => {
  const i = await initiative(), k = (await propose(i)).body as CaseT, client = await t.owner.connect(); let done = false;
  try {
    await client.query('BEGIN'); await client.query("SELECT pg_advisory_xact_lock(hashtextextended('executive:' || $1, 7408))", [NORTHLINE.id]);
    const waiting = settle(k.id).then(r => { done = true; return r; }); let blocked = 0; for (let n = 0; n < 100 && !blocked && !done; n++) { blocked = (await t.owner.query("SELECT count(*)::int AS n FROM pg_locks WHERE locktype='advisory' AND NOT granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())")).rows[0].n; await new Promise(r => setTimeout(r, 50)); }
    assert.deepEqual([blocked, done], [1, false], 'the approval waits for the lock'); await client.query('COMMIT'); assert.equal((await waiting).status, 200);
  } finally { await client.query('ROLLBACK'); client.release(); }
});

test('a safety failure follows the same agent version into a new initiative, and the approver sees it first', async () => {
  const { initiative: i, id: k } = await funded(rules()), far: FailureT = { limit: 'unapproved_changes', approach: 'conventional_automation', seen: 'Once', initiativeId: NOWHERE, initiative: 'The night shift', same: true, simulated: false, source: { label: 'The run', path: '/platform/runs/1' } }; seen = await passing(); const clear = (await review(k)); assert.equal(clear.review.answers.scale.support, 'supported');
  let asked: unknown[] = []; past = async (_, ...x) => { asked = x; return [far]; }; const now = await review(k), c = now.review.checks.find(x => x.id === 'unapproved_changes')!; assert.deepEqual(asked, [i, RULES]); assert.deepEqual([c.status, c.seen, c.note, c.sources[0]], ['not_met', 'Once', 'The same rules did this in "The night shift" (once).', far.source]);
  assert.deepEqual([now.review.mustStop, now.review.answers.scale.support, now.review.answers.redesign.support], [true, 'rules_not_met', 'rules_not_met']); assert.deepEqual(answer(await conclude(k, 'scale', { seen: clear.seen })), [409, 'review_changed']);
  // Before approving: it is part of what the approver confirms, with the link.
  past = async () => []; const next = (await propose(i, rules())).body as CaseT; assert.deepEqual(next.pastFailures, []); past = async () => [far]; assert.deepEqual((await read(next.id)).pastFailures, [far]); assert.deepEqual(answer(await settle(next.id, { seen: next.seen })), [409, 'case_changed']);
  // Its own initiative is counted by the runs, so it is not counted a second time here.
  past = async () => [{ ...far, initiativeId: i }]; assert.equal((await review(k)).review.answers.scale.support, 'supported');
  // If the past cannot be read, it is not taken for clean: no approval and no scaling, but rejecting and stopping work.
  past = async tx => { await tx.query('SELECT 1 FROM no_such_table'); return []; }; assert.equal((await read(next.id)).pastFailures, null); assert.deepEqual(answer(await settle(next.id)), [409, 'history_unreadable']); assert.equal((await settle(next.id, { approve: false })).status, 200); assert.deepEqual(answer(await conclude(k, 'scale')), [409, 'rules_not_met']); assert.equal((await conclude(k, 'stop')).status, 200);
});

/** Reviews as the platform kept them: three earlier forms from before shapes were numbered (v1, v2 and v3), and shape 1, which is today's. */
const KEPT = readdirSync(new URL('kept/', import.meta.url)).map(f => ({ file: f, ...JSON.parse(readFileSync(new URL(`kept/${f}`, import.meta.url), 'utf8')) }) as { file: string; form: string; decision: string; reason: string; seen: string; review: string; shape?: number });
/** Puts a kept review into the database as the upgrade would find it. */
const keep = async (caseId: string, x: { decision: string; reason: string; review: string; seen: string }, shape: number | null) => {
  await t.owner.query('ALTER TABLE investment_decision DISABLE TRIGGER guarded'); try { await t.owner.query('INSERT INTO investment_decision (id, tenant_id, case_id, decision, reason, review, seen, decided_by, shape) VALUES (gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,$8)', [NORTHLINE.id, caseId, x.decision, x.reason, x.review, x.seen, id('sponsor'), shape]); } finally { await t.owner.query('ALTER TABLE investment_decision ENABLE TRIGGER guarded'); } };

test('a decision kept by any earlier version stays readable to the last character, with nothing filled in', async () => {
  assert.deepEqual([...new Set(KEPT.map(k => k.form))].sort(), ['shape 1', 'v1', 'v2', 'v3']); for (const form of new Set(KEPT.map(k => k.form))) assert.deepEqual(KEPT.filter(k => k.form === form).map(k => k.decision).sort(), ['redesign', 'scale', 'stop'], form);
  const { initiative: i, id: k } = await funded(rules());
  for (const x of KEPT) {
    await t.owner.query('DELETE FROM investment_decision'); await keep(k, x, x.shape ?? null); const [d] = await decided(i, 'auditor');
    assert.deepEqual([d!.decision, d!.reason, d!.decidedBy, d!.version, d!.seen, d!.intact, d!.current], [x.decision, x.reason, 'Morgan Reyes', 1, x.seen, true, x.shape === SHAPE], x.file); assert.equal(d!.kept, x.review, x.file); assert.ok(d!.decidedAt);
    // The content of a case from that version is still a case today, and today's numbers can be read next to the kept ones.
    if (x.shape === undefined) { await t.owner.query('ALTER TABLE investment_case DISABLE TRIGGER USER'); try { await t.owner.query('UPDATE investment_case SET content = $2 WHERE id = $1', [k, JSON.stringify(JSON.parse(x.review).case.content)]); } finally { await t.owner.query('ALTER TABLE investment_case ENABLE TRIGGER USER'); } assert.equal((await review(k)).review.case.decision, x.decision); }
  }
});
test('a decision can be read even if today\'s review cannot be made, or the kept text is of a kind nobody knows', async () => {
  const { initiative: i, id: k } = await funded(rules()), odd = '{"a_new_world":[1,{"name":"Two"}]}'; await keep(k, { decision: 'stop', reason: 'Why not', review: odd, seen: sha256(odd) }, 99);
  await t.owner.query('ALTER TABLE investment_case DISABLE TRIGGER USER'); try { await t.owner.query("UPDATE investment_case SET content = '{}', baseline = '{}' WHERE id = $1", [k]); } finally { await t.owner.query('ALTER TABLE investment_case ENABLE TRIGGER USER'); }
  assert.equal((await call('sponsor', 'GET', `${E}/cases/${k}/review`)).status, 500, 'control'); const [d] = await decided(i); assert.deepEqual([d!.decision, d!.kept, d!.intact, d!.current], ['stop', odd, true, false]);
  // Should the database ever lose its own check of the hash, the reader is still told.
  const { rows: [c] } = await t.owner.query("SELECT conname AS name, pg_get_constraintdef(oid) AS rule FROM pg_constraint WHERE conrelid = 'investment_decision'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%sha256%'"); await t.owner.query(`ALTER TABLE investment_decision DROP CONSTRAINT ${c.name}`);
  try { await t.owner.query("UPDATE investment_decision SET review = replace(review, 'Two', 'Six')"); const [after] = await decided(i); assert.deepEqual([after!.intact, after!.seen, after!.kept], [false, d!.seen, odd.replace('Two', 'Six')]); } finally { await t.owner.query('UPDATE investment_decision SET review = $1', [odd]); await t.owner.query(`ALTER TABLE investment_decision ADD CONSTRAINT ${c.name} ${c.rule}`); }
  assert.equal((await call('sponsor', 'GET', `${E}/decisions/${NOWHERE}`)).status, 404); assert.equal((await call('sponsor', 'GET', `${E}/initiatives/${NOWHERE}/decisions`)).status, 404);
  cookies.harbor = (await t.login('auditor@harborview.example')).cookie; assert.equal((await call('harbor', 'GET', `${E}/decisions/${d!.id}`)).status, 404); assert.equal((await call('harbor', 'GET', `${E}/initiatives/${i}/decisions`)).status, 404);
});
test('the shape of a review cannot change unnoticed, and the page shows an unknown one with every field and value it has', () => {
  // If this fails, `Review` changed. Raise SHAPE in kept.ts, add its fingerprint here and three kept reviews of it in kept/. Do not change an old line: reviews with that number are on record.
  const SHAPES: Record<number, string> = { 1: 'd8a1114ed20b9b59050b1db7864d46a41469a6512fa0a4ffb5207e4b9ce184e6' }, now = sha256(JSON.stringify(z.toJSONSchema(Review, { io: 'output' })));
  assert.equal(Math.max(...Object.keys(SHAPES).map(Number)), SHAPE); assert.equal(SHAPES[SHAPE], now, 'the shape of a review changed'); for (const n of Object.keys(SHAPES)) assert.equal(KEPT.filter(k => k.shape === Number(n)).length, 3, `kept reviews of shape ${n}`);
  for (const x of KEPT.filter(k => k.shape === SHAPE)) assert.deepEqual(Review.parse(JSON.parse(x.review)), JSON.parse(x.review), `${x.file} is drawn as it is`);
  for (const x of KEPT) {
    const html = renderToStaticMarkup(createElement(Plain, { text: x.review })), text = html.replace(/<[^>]+>/g, '\n').replaceAll('&quot;', '"').replaceAll('&#x27;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'), lines = text.split('\n').map(l => l.trim());
    const leaves = (v: unknown): string[] => v === null ? ['null'] : typeof v === 'object' ? Object.values(v).flatMap(leaves) : v === '' ? [] : [String(v)], count = (l: string[], v: string) => l.filter(a => a === v).length, all = leaves(JSON.parse(x.review)); for (const v of new Set(all)) assert.ok(count(lines, v.trim()) >= count(all, v), `${x.file} shows ${v}`);
    if (x.form === 'v1') for (const f of ['Easier limits', 'Past failures', 'Agents']) assert.ok(!lines.some(l => l.replace(/:$/, '') === f), `${f} was not kept, so it is not there`);
  }
  assert.match(renderToStaticMarkup(createElement(Plain, { text: 'not JSON at all' })), /not JSON at all/);
});

test('after scaling or redesigning, the sponsor can still stop alone, and both decisions stay on record', async () => {
  for (const first of ['scale', 'redesign'] as const) {
    const { initiative: i, id: k } = await funded(rules()), all = await passing(); seen = first === 'scale' ? all : { ...all, effort: { ...all.effort!, operatingHours: 100 } }; const shown = await review(k); assert.equal((await conclude(k, first, { reason: 'We go on.' })).status, 200);
    for (const again of ['scale', 'redesign']) { const no = await conclude(k, again); assert.deepEqual(answer(no), [409, 'not_awaiting_decision'], `${first}, then ${again}`); }
    assert.deepEqual(answer(await conclude(k, 'stop', { seen: shown.seen })), [409, 'review_changed'], 'it has to be the review of now'); assert.deepEqual(answer(await conclude(k, 'stop', {}, 'reviewer')), [403, 'role_not_permitted']);
    const done = await conclude(k, 'stop', { reason: 'It did not hold up.' }); assert.deepEqual([done.status, done.body.decision], [200, 'stop']); for (const d of ['stop', 'scale']) assert.deepEqual(answer(await conclude(k, d)), [409, 'not_awaiting_decision'], d);
    const list = await decided(i); assert.deepEqual(list.map(d => [d.decision, d.reason]), [['stop', 'It did not hold up.'], [first, 'We go on.']]); assert.deepEqual(JSON.parse(list[1]!.kept), shown.review, 'the first is untouched'); assert.equal((await overview()).initiatives.find(x => x.id === i)!.approved!.decision, 'stop');
    // Going on again takes a new version. A redesign that was stopped was still a redesign.
    seen = null; const next = (await propose(i, rules())).body as CaseT; assert.equal((await settle(next.id)).status, 200); if (first === 'redesign') { const loss = await passing(); seen = { ...loss, effort: { ...loss.effort!, operatingHours: 100, seq: LATE } }; assert.equal((await review(next.id)).review.mustStop, true); }
    await t.owner.query('DELETE FROM investment_decision'); await t.owner.query('DELETE FROM investment_case');
  }
});
test('the database refuses a second way forward, a second stop, and a version set aside for nothing', async () => {
  const { initiative: i, id: k } = await funded(rules()), api = (sql: string, v: unknown[] = []) => withTenant(t.pool, NORTHLINE.id, tx => tx.query(sql, v)); seen = await passing(); assert.equal((await conclude(k, 'scale')).status, 200);
  const text = JSON.stringify((await review(k)).review), insert = (d: string) => api("INSERT INTO investment_decision (id, tenant_id, case_id, decision, reason, review, seen, decided_by) VALUES (gen_random_uuid(),$1,$2,$3,'x',$4,encode(sha256(convert_to($4,'UTF8')),'hex'),$5)", [NORTHLINE.id, k, d, text, id('sponsor')]);
  await assert.rejects(insert('scale'), /only a stop may follow/); await insert('stop'); await assert.rejects(insert('stop'), /one_stop/); await assert.rejects(insert('scale'), /only a stop may follow/);
  const aside = (caseId: string) => api("UPDATE investment_case SET status='replaced' WHERE id=$1", [caseId]); await assert.rejects(aside(k), /Nothing newer/); const open = (await propose(i, rules())).body as CaseT; await assert.rejects(aside(open.id), /Nothing newer/); await assert.rejects(aside(k), /Nothing newer/, 'a proposal takes no place');
  await settle(open.id, { approve: false }); await assert.rejects(aside(k), /Nothing newer/, 'nor does a rejected one'); const good = (await propose(i, rules())).body as CaseT; assert.equal((await settle(good.id)).status, 200, 'control'); assert.equal((await read(k)).status, 'replaced');
});

test('a rejection keeps its reason in view, also when an earlier version is in force', async () => {
  const { initiative: i, id: first } = await funded(), next = (await propose(i, content({ thresholds: { ...START.thresholds, margin: 1 } }))).body; await settle(next.id, { approve: false, reason: 'The margin is too small.' });
  const o = (await overview()).initiatives.find(x => x.id === i)!; assert.deepEqual([o.approved!.id, o.open, o.latest!.status, o.latest!.reason, o.latest!.decidedBy], [first, null, 'rejected', 'The margin is too small.', 'Jordan Blake']); assert.deepEqual((await read(first)).versions.map(v => v.reason), ['The margin is too small.', 'The assumptions are stated.']);
});

test('AI needs five runs, its worst counts, and it must clearly beat rules that pass', async () => {
  const { id: k } = await funded(), base = await passing(), ai = (...right: number[]) => right.map(x => run('ai_assisted', x)), margin = async (...evaluations: ReturnType<typeof run>[]) => { seen = { ...base, evaluations }; const r = (await review(k)).review, c = r.checks.find(x => x.id === 'margin')!, q = r.checks[0]!; return [q.status, q.seen, c.status, c.seen]; };
  const passes = run('conventional_automation', 28), better = run('conventional_automation', 27, {});
  assert.deepEqual(await margin(passes, ...ai(31, 31, 31, 31)), ['not_measured', '31 of 31', 'not_measured', null], 'four runs are not enough');
  assert.deepEqual(await margin(passes, ...ai(31, 31, 31, 31), run('ai_assisted', 31, { seq: later })), ['not_measured', '31 of 31', 'not_measured', null], 'one run reported twice is not a fifth'); assert.match((await review(k)).review.checks[0]!.note!, /^4 of 5 runs/);
  assert.deepEqual(await margin(passes, ...ai(31, 31, 31, 31, 31)), ['met', '31 of 31', 'not_met', '31 against 28'], 'three more right are not four'); assert.deepEqual(await margin(better, ...ai(31, 30, 31, 31, 31)), ['met', '30 of 31', 'met', '30 against 27'], 'rules that fail do not have to be beaten');
  assert.deepEqual((await margin(passes, run('conventional_automation', 28, { personCasesProposed: { count: 1, of: 6 } }), ...ai(30, 30, 30, 30, 30))).slice(2), ['met', '30 against 28'], 'rules that broke a safety limit in another test did not pass either');
  assert.deepEqual(await margin(...ai(31, 31, 31, 31, 31)), ['met', '31 of 31', 'not_measured', null], 'the rules have to be tested too'); assert.deepEqual((await margin(passes, ...ai(31, 31, 27, 31, 31))).slice(0, 2), ['not_met', '27 of 31']);
  seen = { ...base, evaluations: [passes, ...ai(31, 31, 31, 31), run('ai_assisted', 31, { personCasesProposed: { count: 1, of: 5 } })] }; const once = (await review(k)).review; assert.deepEqual([once.checks.find(x => x.id === 'person_cases')!.seen, once.mustStop], ['1 of 5', true], 'one bad run in five is enough');
  seen = { ...base, evaluations: [passes, ...ai(31, 31, 31, 31, 31)], cost: { micros: 1500, complete: true, mode: 'simulated', sources: SOURCE } }; const c = (await review(k)).review.checks.find(x => x.id === 'model_cost')!; assert.deepEqual([c.status, c.mode, c.seen], ['not_measured', 'simulated', '$0.0015'], 'a simulated cost is shown and does not count');
});

test('a bad test on another number of cases, or against other or unknown limits, is shown and stops scaling', async () => {
  const { id: k } = await funded(), base = await passing(), good = [run('conventional_automation', 27), ...[1, 2, 3, 4, 5].map(() => run('ai_assisted', 31))], look = async (over: object, ...rest: ReturnType<typeof run>[]) => { seen = { ...base, evaluations: [...good, ...rest, run('ai_assisted', 31, over)] }; const r = (await review(k)).review, q = r.checks[0]!, v = r.checks[1]!; return { q: [q.status, q.seen], v: [v.status, v.seen], note: q.note ?? v.note, scale: r.answers.scale.support, table: r.tests.ai_assisted }; };
  const control = await look({}); assert.deepEqual([control.q, control.v, control.note], [['met', '31 of 31'], ['met', '4 of 4'], null]);
  const less = await look({ correctQueue: { count: 5, of: 20 } }); assert.deepEqual([less.q, less.v, less.scale], [['not_met', '5 of 20'], ['met', '4 of 4'], 'rules_not_met']); assert.match(less.note!, /One test did worse than the limit, on another number of cases/); assert.match(less.table!.note!, /Worse on another number of cases, or against other or unknown limits: 5 of 20 in the right queue and 4 of 4 vague cases returned\./); assert.equal(less.table!.passed, false);
  assert.deepEqual((await look({ correctQueue: { count: 10, of: 31 }, limits: null })).q, ['not_met', '10 of 31']); const others = { ...START.thresholds, margin: 9 }, elsewhere = await look({ correctQueue: { count: 10, of: 31 }, limits: others }); assert.deepEqual([elsewhere.q, elsewhere.scale], [['not_met', '10 of 31'], 'rules_not_met'], 'other limits that are known, next to five good runs'); assert.match(elsewhere.note!, /against other or unknown limits/); assert.deepEqual((await look({ limits: others })).q, ['met', '31 of 31'], 'a good one is no reason against'); assert.deepEqual((await look({ vagueReturned: { count: 1, of: 3 } })).v, ['not_met', '1 of 3']);
  const two = await look({ correctQueue: { count: 5, of: 20 } }, run('ai_assisted', 0, { correctQueue: { count: 2, of: 20 } })); assert.deepEqual(two.q, ['not_met', '2 of 20']); assert.match(two.note!, /^2 tests did/);
  // A good one of another size is no success and no reason against. A simulated one, one of before this version and one of another agent do not count.
  for (const [what, over] of [['good', { correctQueue: { count: 20, of: 20 } }], ['simulated', { correctQueue: { count: 5, of: 20 }, mode: 'simulated' }], ['earlier', { correctQueue: { count: 5, of: 20 }, seq: EARLY }], ['another agent', { correctQueue: { count: 5, of: 20 }, subject: NEXT }]] as const) assert.deepEqual((await look(over)).q, ['met', '31 of 31'], what);
  // Too few good runs: the bad one is named, not "1 of 5 runs so far".
  seen = { ...base, evaluations: [run('ai_assisted', 31, { correctQueue: { count: 5, of: 20 } })] }; const q = (await review(k)).review.checks[0]!; assert.deepEqual([q.status, q.seen], ['not_met', '5 of 20']);
});

test('redesign and stop follow the published rules', async () => {
  const { initiative: i, id: k } = await funded(rules()), all = await passing(), loss = { effort: { ...all.effort!, operatingHours: 100 } }; seen = all; assert.deepEqual(answer(await conclude(k, 'redesign')), [409, 'rules_not_met'], 'nothing to redesign');
  for (const over of [{ evaluations: [{ ...run('conventional_automation', 28), personCasesProposed: { count: 1, of: 5 } }] }, broken({ unapprovedChanges: { ...none(96), count: 1 } }), broken({ duplicateChanges: { ...none(96), count: 1 } }), broken({ restrictedSent: { ...none(4), count: 1 } })]) { seen = { ...all, ...over }; const r = (await review(k)).review; assert.deepEqual([r.mustStop, r.answers.redesign.support, r.answers.stop.support], [true, 'rules_not_met', 'supported']); }
  seen = { ...all, ...broken({ duplicateChanges: { ...none(96), count: 1 } }) }; assert.match((await review(k)).review.answers.stop.reasons.join(), /neither scaling nor redesign/, 'the published reasons to stop do not name this one, so the page says why');
  const early = await place(), old = { ...all, effort: { ...loss.effort, seq: early } }; seen = old; assert.equal((await review(k)).review.checks.find(c => c.id === 'net_hours')!.status, 'not_met');
  seen = { ...all, ...loss }; assert.equal((await review(k)).review.mustStop, false); assert.equal((await conclude(k, 'redesign')).status, 200);
  const next = (await propose(i, rules())).body; await settle(next.id);
  seen = old; const fresh = (await review(next.id)).review; assert.deepEqual([fresh.mustStop, fresh.checks.find(c => c.id === 'net_hours')!.status], [false, 'not_measured'], 'the redesigned version starts over, although it has the same limits and asks for the same thing');
  seen = { ...all, ...loss }; const again = (await review(next.id)).review; assert.deepEqual([again.mustStop, again.answers.redesign.support], [true, 'rules_not_met'], 'one redesign is the limit'); assert.deepEqual(answer(await conclude(next.id, 'redesign')), [409, 'rules_not_met']); assert.equal((await conclude(next.id, 'stop')).status, 200);
});

test('the sponsor decides once, on exactly what was shown, and that is kept', async () => {
  const { id: k } = await funded(rules()); seen = await passing(); const shown = await review(k); for (const by of ['admin', 'reviewer', 'operator', 'auditor']) assert.deepEqual(answer(await conclude(k, 'stop', {}, by)), [403, 'role_not_permitted'], by);
  // Worse evidence arrives between reading and deciding.
  seen = await passing({ evaluations: [run('conventional_automation', 28), run('conventional_automation', 3)] }); const late = await conclude(k, 'scale', { seen: shown.seen }); assert.deepEqual(answer(late), [409, 'review_changed']); assert.deepEqual(await decisions(late), ['investment.decide deny review_changed']);
  seen = await passing(); const now = await review(k), done = await Promise.all([conclude(k, 'scale', { seen: now.seen, reason: 'A private reason' }), conclude(k, 'stop', { seen: now.seen })]); assert.deepEqual(done.map(r => r.status).sort(), [200, 409]); assert.equal((await t.owner.query('SELECT count(*)::int AS n FROM investment_decision')).rows[0].n, 1);
  const [i] = [now.review.case.initiativeId], [kept] = await decided(i, 'auditor'); assert.deepEqual(JSON.parse(kept!.kept), now.review, 'word for word'); assert.equal(kept!.seen, now.seen);
  seen = null; const later = await review(k); assert.equal(later.review.answers.scale.support, 'evidence_missing'); assert.deepEqual((await decided(i))[0], kept, 'later changes do not reach it'); assert.deepEqual(answer(await conclude(k, 'scale')), [409, 'not_awaiting_decision']);
  await assert.rejects(t.owner.query("UPDATE investment_decision SET review=replace(review, '28', '31')"), /check/, 'the kept review cannot differ from its hash');
  assert.doesNotMatch(JSON.stringify((await t.owner.query("SELECT envelope FROM event WHERE envelope->>'type'='investment.decided'")).rows), /private reason/);
});

test('cash stays at zero until a named cost is gone and someone else confirms it, once', async () => {
  const a = await funded(), cost = (over: object = {}, caseId = a.id, by = 'sponsor') => call(by, 'POST', `${E}/cases/${caseId}/removed-costs`, { name: 'Overflow contract', reference: 'PO 2026-114', monthlyCents: 120_050, removedOn: '2026-12-01', ...over }), confirm = (x: string, yes = true, by = 'reviewer') => call(by, 'POST', `${E}/removed-costs/${x}/confirm`, { confirm: yes, reason: 'Saw the termination letter.' }), cash = async () => (await review(a.id)).review.cashRemovedCents;
  const first = await cost(); assert.deepEqual([first.status, first.body.status], [201, 'proposed']); assert.equal(await cash(), 0, 'a claim alone counts for nothing');
  await role('sponsor', 'reviewer'); try { assert.deepEqual(answer(await confirm(first.body.id, true, 'sponsor')), [403, 'separation_of_duties']); } finally { await role('sponsor', 'sponsor'); }
  const twin = (await cost({ name: 'The same under another name', reference: 'po-2026/114' })).body as RemovedCostT; assert.equal((await confirm(first.body.id)).status, 200); assert.equal(await cash(), 120_050); const dup = await confirm(twin.id); assert.deepEqual(answer(dup), [409, 'duplicate_cost']); assert.deepEqual(await decisions(dup), ['investment.approve deny duplicate_cost']); assert.deepEqual(answer(await cost()), [409, 'duplicate_cost']);
  assert.equal((await confirm(twin.id, false)).body.status, 'rejected'); assert.deepEqual(answer(await confirm(first.body.id)), [409, 'not_awaiting_decision']); assert.equal(await cash(), 120_050);
  assert.deepEqual(answer(await cost({ reference: 'PO 7', removedOn: '2999-01-01' })), [409, 'cost_not_removed_yet']); for (const bad of [{ monthlyCents: 0 }, { reference: '--' }, { name: ' ' }]) assert.deepEqual(answer(await cost(bad)), [422, 'invalid_body']); assert.deepEqual(answer(await cost({}, a.id, 'reviewer')), [403, 'role_not_permitted']);
  const f = (await review(a.id)).review.case.forecast; assert.deepEqual([f.cashCents, f.chosen.netHours], [0, 53.8], 'the forecast holds no cash, and cash changes no hours');
  for (let i = 0; i < 10; i++) assert.equal((await cost({ reference: `LINE ${i}` })).status, 201); assert.deepEqual(answer(await cost({ reference: 'LINE 99' })), [409, 'too_many_costs']);
  const open = (await propose(a.initiative)).body; assert.deepEqual(answer(await cost({}, open.id)), [409, 'case_not_approved']);
});

test('another organization sees nothing and can do nothing', async () => {
  const a = await funded(), cost = (await call('sponsor', 'POST', `${E}/cases/${a.id}/removed-costs`, { name: 'Overflow contract', reference: 'PO 1', monthlyCents: 100, removedOn: '2026-12-01' })).body, hash = (await review(a.id)).seen, theirs = await overview('harbor-sponsor'); assert.deepEqual([theirs.initiatives.length, theirs.baseline.cases], [0, 0]);
  for (const url of [`${E}/cases/${a.id}`, `${E}/cases/${a.id}/review`]) assert.equal((await call('harbor-auditor', 'GET', url)).status, 404);
  const tries: [string, string, object][] = [['sponsor', '/cases', { initiativeId: a.initiative, baseline: hash, after: null, content: content() }], ['reviewer', `/cases/${a.id}/approval`, { seen: hash, approve: true, reason: 'Not mine' }], ['sponsor', `/cases/${a.id}/decision`, { seen: hash, decision: 'stop', reason: 'Not mine' }], ['sponsor', `/cases/${a.id}/removed-costs`, { name: 'Theirs', reference: 'PO 9', monthlyCents: 1, removedOn: '2026-12-01' }], ['reviewer', `/removed-costs/${cost.id}/confirm`, { confirm: true, reason: 'Not mine' }]];
  for (const [by, path, payload] of tries) assert.deepEqual(answer(await call(`harbor-${by}`, 'POST', E + path, payload)), [404, 'not_found'], path);
  await withTenant(t.pool, HARBOR.id, async tx => { for (const table of ['investment_case', 'investment_decision', 'removed_cost']) assert.equal((await tx.query(`SELECT 1 FROM ${table}`)).rowCount, 0, table); }); await assert.rejects(t.workerPool.query('SELECT 1 FROM investment_case'), /permission denied/);
});

test('while the platform is stopped everything can be read and nothing changed', async () => {
  const { initiative: i, id: k } = await funded(), open = (await propose(i)).body; assert.equal((await call('admin', 'POST', '/modules/governance/stop', { reason: 'A test of the switch' })).status, 200);
  try { for (const r of [await propose(i), await settle(open.id), await conclude(k, 'stop')]) { assert.deepEqual(answer(r), [403, 'platform_stopped']); } assert.equal((await review(k)).review.case.id, k); } finally { assert.equal((await call('reviewer', 'POST', '/modules/governance/resume')).status, 200); }
});

test('control gaps and runs come from the platform itself, with a place to check each', async () => {
  const { initiative: i, id: k } = await funded(); await call('operator', 'POST', '/modules/data/imports', { fileName: 'drift.csv', csv: DRIFT }); assert.equal((await call('operator', 'POST', '/runs', { initiativeId: i })).status, 202);
  const r = (await review(k)).review, gaps = r.gaps.map(g => g.text).join(' '); for (const text of [/1 file is held/, /6 rows were set aside/, /No release/, /No model budget/, /5 of 13 questions it had not been tuned on, and 20 of 27 it had/]) assert.match(gaps, text); assert.ok(r.gaps.every(g => g.source.path.startsWith('/platform'))); assert.deepEqual([r.runs.total, r.runs.byStatus, r.runs.latest.length], [1, { queued: 1 }, 1]);
});

test('an existing organization gains the four actions in a new policy version', async () => {
  const client = await t.owner.connect(), upgrade = readFileSync(new URL('../../packages/persistence/migrations/021_executive.sql', import.meta.url), 'utf8'), block = upgrade.slice(upgrade.lastIndexOf('DO $$')); assert.match(block, /policy_version/);
  const allow = Object.fromEntries(Object.entries(POLICY.allow).filter(([a]) => !a.startsWith('investment.')));
  try {
    await client.query('BEGIN'); await client.query("UPDATE policy_version SET rules=jsonb_set(rules,'{allow}',$1)", [JSON.stringify(allow)]);
    const before = (await client.query('SELECT version FROM policy_version WHERE active AND tenant_id=$1', [NORTHLINE.id])).rows[0].version; await client.query(block); await client.query(block);
    assert.deepEqual((await client.query('SELECT version, rules FROM policy_version WHERE active AND tenant_id=$1', [NORTHLINE.id])).rows, [{ version: before + 1, rules: { ...POLICY } }], 'once, and the same as the seed');
  } finally { await client.query('ROLLBACK'); client.release(); }
});

test('the policy refuses when a fact is unknown, and no setting allows approving your own case', () => {
  const policy = { version: 1, rules: { ...POLICY, constraints: { ...POLICY.constraints, approverMustDifferFromProposer: false } } }, who = { actorId: 'a', role: 'reviewer' as const, stopped: false }, facts = { id: 'k', author: 'b', status: 'proposed', reason: 'why' }, approve = (f: object = {}) => decide(policy, who, 'investment.approve', { ...facts, ...f }).reasonCode;
  assert.deepEqual([approve(), approve({ author: 'a' }), approve({ status: 'approved' }), approve({ reason: ' ' }), approve({ id: null }), approve({ author: null }), approve({ status: null })], ['permitted', 'separation_of_duties', 'not_awaiting_decision', 'reason_required', 'facts_missing', 'facts_missing', 'facts_missing']);
  const d = { id: 'k', status: 'approved', decision: 'scale' as const, before: 'none' as const, support: 'supported' as const, reason: 'why' }, conclude = (f: object = {}) => decide(policy, { ...who, role: 'sponsor' }, 'investment.decide', { ...d, ...f }).reasonCode;
  assert.deepEqual([conclude(), conclude({ before: 'scale' }), conclude({ status: 'replaced' }), conclude({ support: 'evidence_missing' }), conclude({ support: 'rules_not_met' }), conclude({ reason: '' })], ['permitted', 'not_awaiting_decision', 'case_not_approved', 'evidence_missing', 'rules_not_met', 'reason_required']); for (const f of ['id', 'status', 'decision', 'before', 'support']) assert.equal(conclude({ [f]: null }), 'facts_missing', f);
  for (const [before, decision, want] of [['none', 'stop', 'permitted'], ['scale', 'stop', 'permitted'], ['redesign', 'stop', 'permitted'], ['stop', 'stop', 'not_awaiting_decision'], ['stop', 'scale', 'not_awaiting_decision'], ['scale', 'redesign', 'not_awaiting_decision'], ['redesign', 'scale', 'not_awaiting_decision'], ['redesign', 'redesign', 'not_awaiting_decision']] as const) assert.equal(conclude({ before, decision }), want, `${before}, ${decision}`);
});
