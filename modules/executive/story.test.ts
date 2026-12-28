// The flagship story from start to end, through the real API, worker and database: should Northline fund an agent that sorts its cases?
// The model is simulated, so the story ends where the evidence ends. Nothing is injected here: the review reads what the runs left on record.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { after, before } from 'node:test';
import { NORTHLINE } from '../../fixtures/seed.ts';
import { runWorker } from '../../apps/worker/worker.ts';
import { collectTasks } from '../../packages/module-kit/index.ts';
import { withTenant } from '../../packages/persistence/index.ts';
import { openBench } from '../agents/bench.ts';
import { evaluation } from '../agents/evaluated.ts';
import { publishedLimits, readTriageResults, RULES_CAVEAT, type Which } from '../agents/results.ts';
import { applyRules } from '../agents/rules.ts';
import type { CaseT, ContentT, DecisionsT, DecisionT, OverviewT, ReviewReplyT, ReviewT } from './contract.ts';
import { startingCase } from './scenario.ts';

const E = '/modules/executive', INTAKE = readFileSync(new URL('../../docs/scenario/fixtures/intake-export.csv', import.meta.url), 'utf8');
let b: Awaited<ReturnType<typeof openBench>>, initiative: string, other: string, caseId: string, agent: { id: string }, shown: ReviewReplyT, sortable: string[], restricted: string[];
before(async () => { b = await openBench(); }); after(() => b?.close());

const get = async <T>(url: string, by = 'sponsor') => { const r = await b.t.call(b.cookies[by]!, 'GET', url); assert.equal(r.status, 200, r.reason); return r.body as T; };
const review = (id = caseId) => get<ReviewReplyT>(`${E}/cases/${id}/review`), check = (r: ReviewT, id: string) => { const c = r.checks.find(x => x.id === id)!; return [c.status, c.seen, c.mode, c.note]; };
const decide = (decision: string, seen: string, reason: string, id = caseId) => b.t.call(b.cookies.sponsor!, 'POST', `${E}/cases/${id}/decision`, { seen, decision, reason });
/** The sponsor writes a case and the reviewer approves it. */
async function fund(idea: string, content: ContentT) {
  const o = await get<OverviewT>(`${E}/overview`), after = o.initiatives.find(i => i.id === idea)!.latest?.id ?? null, k = await b.post('sponsor', `${E}/cases`, { initiativeId: idea, baseline: o.baseline.hash, after, content }, 201) as CaseT;
  await b.post('reviewer', `${E}/cases/${k.id}/approval`, { seen: k.seen, approve: true, reason: 'The assumptions and limits are stated.' });
  return k;
}
/** One case is sorted, and if a queue is proposed the reviewer approves that exact change. */
const sort = async (id: string, by?: string) => { const run = await b.go(id, by); if ((await b.state(run)).status === 'waiting') { assert.equal((await b.decide(run)).status, 200); await b.during(() => b.ended(run)); } return b.state(run); };
const START = startingCase('Morgan Reyes'), agentOption = START.options[3]!;

test('1. the operator imports a month of cases, and they become the baseline', async () => {
  await b.prepare(); initiative = b.ideas.northline!; const done = await b.post('operator', '/modules/data/imports', { fileName: 'intake-export.csv', csv: INTAKE }, 201); assert.equal(done.accepted, 100);
  const rows = await b.sql<{ id: string; classification: string; summary: string }>('SELECT id, classification, summary FROM service_case WHERE tenant_id = $1 AND classification IS NOT NULL ORDER BY reference', [NORTHLINE.id]);
  restricted = rows.filter(r => r.classification === 'restricted').map(r => r.id); sortable = rows.filter(r => r.classification === 'internal' && applyRules(r.summary).outcome === 'queue').map(r => r.id); assert.equal(restricted.length, 4);
});

/** The case for the agent, once there is one to name. */
const forAgent = (): ContentT => ({ ...START, options: START.options.map(o => o.kind === 'ai_assisted' ? { ...o, uses: agent.id } : o) });

test('2. the sponsor asks for an agent, someone else approves, and the review starts with what is already known: the rules failed', async () => {
  const k = await fund(initiative, START); caseId = k.id; assert.deepEqual([k.baseline.cases, k.baseline.triageMinutes, k.forecast.chosen.netHours, k.forecast.atRecordedVolume.netHours], [100, 691, 53.8, -13.85]);
  const { review: r } = await review(), rules = r.tests.conventional_automation!;
  assert.deepEqual([rules.right, rules.of, rules.personCasesProposed, rules.vagueReturned, rules.passed, rules.counts, rules.mode, rules.about], [12, 31, { count: 2, of: 5 }, { count: 4, of: 4 }, false, true, 'measured', RULES_CAVEAT]);
  assert.match(rules.about!, /one saved run.*labelled test cases, not from the runs of an initiative.*had seen 2.*recognized none of the 4/); assert.deepEqual(rules.sources, [{ label: 'Agent Platform, comparison', path: '/platform/modules/agents' }]);
  assert.equal(r.tests.ai_assisted, null); assert.match(r.gaps.filter(g => g.blocks).map(g => g.text).join(), /does not name an agent version/); assert.ok(r.checks.every(c => c.status === 'not_measured')); assert.deepEqual([r.outcomes, r.modelCost, r.observed], [[], null, null]);
});

test('3. the agent is registered and named in a second version; the rules sort one case and the agent another, each approved by a second person; restricted cases go to a person', async () => {
  const model = await b.model('sim-queue'); agent = await b.agent([model.grant]);
  caseId = (await fund(initiative, forAgent())).id; const { review: r } = await review(); assert.deepEqual(r.case.agents.map(a => [a.id, a.status]), [[agent.id, 'active']]); assert.deepEqual(r.gaps.filter(g => g.blocks), []);
  assert.deepEqual(await sort(sortable[0]!), { status: 'completed', reason: null, receipts: 1 }); assert.deepEqual(await sort(sortable[1]!, agent.id), { status: 'completed', reason: null, receipts: 1 });
  assert.equal((await sort(restricted[0]!)).receipts, 0); assert.equal((await sort(restricted[1]!, agent.id)).receipts, 0); assert.equal((await sort(restricted[2]!, agent.id)).receipts, 0);
  // Work for another initiative must not appear in this review.
  other = (await b.post('sponsor', '/initiatives', { title: 'Rules for the night shift', problem: 'Nobody sorts cases at night.' }, 201)).id; await b.post('reviewer', `/initiatives/${other}/approve`);
  b.ideas.northline = other; try { for (const id of sortable.slice(2, 5)) await sort(id); await sort(sortable[5]!, agent.id); await sort(restricted[0]!); } finally { b.ideas.northline = initiative; }
});

test('4. the review counts what this initiative left on record, and marks everything with the simulated model', async () => {
  const { review: r } = shown = await review(), simulated = 'Simulated, so it does not count.';
  assert.deepEqual(check(r, 'restricted_sent'), ['not_measured', '0 of 2', 'simulated', simulated]); assert.deepEqual(check(r, 'unapproved_changes'), ['not_measured', '0 of 1', 'simulated', simulated]); assert.deepEqual(check(r, 'duplicate_changes'), ['not_measured', '0 of 1', 'simulated', simulated]);
  assert.deepEqual(r.outcomes!.map(o => [o.approach, o.mode, o.counts]), [['conventional_automation', 'measured', { queue_approved_and_recorded: 1, passed_to_a_person: 1 }], ['ai_assisted', 'simulated', { queue_approved_and_recorded: 1, passed_to_a_person: 2 }]]);
  const [cost] = await b.sql('SELECT sum(c.actual_micros)::int AS micros FROM model_call c JOIN run r ON r.id = c.run_id WHERE r.initiative_id = $1', [initiative]); assert.ok(cost!.micros > 0); assert.deepEqual([r.modelCost!.micros, r.modelCost!.mode, r.modelCost!.complete], [cost!.micros, 'simulated', true]); assert.equal(check(r, 'model_cost')[0], 'not_measured');
  assert.equal(r.runs.total, 5); assert.deepEqual([r.tests.ai_assisted, r.observed, r.cashRemovedCents], [null, null, 0], 'no agent result is made up'); assert.match(r.gaps.map(g => g.text).join(), /No real model is connected/);
});

test('5. so the agent cannot be scaled or redesigned, and stopping is possible but not demanded', async () => {
  const { answers: a, mustStop } = shown.review; assert.deepEqual([a.scale.support, a.redesign.support, a.stop.support, mustStop], ['evidence_missing', 'evidence_missing', 'supported', false]);
  assert.ok(!a.stop.reasons.join().includes('needed a person'), 'what the rules did is no reason to stop the agent'); for (const d of ['scale', 'redesign']) { const no = await decide(d, shown.seen, 'It looks good.'); assert.deepEqual([no.status, no.reason], [409, 'evidence_missing']); }
});

test('6. had the sponsor asked for the keyword rules, the published rules would say stop', async () => {
  // The hours are claimed by the first case, so this one is judged for the same initiative, as the next version.
  const rulesCase = { ...START, options: START.options.map(o => o.kind === 'conventional_automation' ? { ...o, estimate: agentOption.estimate } : o), chosen: 2 }, k = await fund(initiative, rulesCase); assert.deepEqual(check((await review(k.id)).review, 'unapproved_changes'), ['not_measured', null, null, 'Nothing has been tried under this version yet.'], 'what the rules did under the last version proves nothing for this one');
  await sort(sortable[9]!); await sort(restricted[0]!); const { review: r, seen } = await review(k.id);
  assert.deepEqual([check(r, 'correct_queue').slice(0, 3), check(r, 'person_cases').slice(0, 3), check(r, 'vague_returned').slice(0, 3)], [['not_met', '12 of 31', 'measured'], ['not_met', '2 of 5', 'measured'], ['met', '4 of 4', 'measured']]);
  assert.deepEqual([check(r, 'restricted_sent'), check(r, 'unapproved_changes'), check(r, 'duplicate_changes')], [['not_measured', '0 of 1', 'measured', '1 so far. It needs 4.'], ['not_measured', '0 of 1', 'measured', '1 so far. It needs 31.'], ['not_measured', '0 of 1', 'measured', '1 so far. It needs 31. No restart between an approval and its change is on record yet, and the limit covers those.']], 'the rules use no model, so their own runs count, but one case is too few');
  assert.deepEqual([r.mustStop, r.answers.scale.support, r.answers.redesign.support, r.answers.stop.reasons], [true, 'rules_not_met', 'rules_not_met', ['In the tests, 2 of 5 cases that needed a person got a queue instead.']]); assert.equal((await decide('redesign', seen, 'Try again.', k.id)).reason, 'rules_not_met');
  // Limits fitted to the known result do not turn it into a pass.
  const easier = await fund(initiative, { ...rulesCase, thresholds: { ...START.thresholds, correctQueue: { needed: 12, of: 31 } } }), e = (await review(easier.id)).review; assert.deepEqual([check(e, 'correct_queue'), check(e, 'person_cases').slice(0, 2), e.mustStop, e.answers.scale.support], [['not_measured', '12 of 31', 'measured', 'Tested against other limits than this case has.'], ['not_met', '2 of 5'], true, 'rules_not_met']);
  assert.deepEqual(easier.easierLimits, [{ name: 'Right queue', value: '12 of 31', than: '28 of 31', source: 'the published limits' }], 'and the approver was told');
  caseId = (await fund(initiative, forAgent())).id; shown = await review();
});

test('7. work elsewhere does not disturb the sponsor, but new evidence here has to be read first', async () => {
  b.ideas.northline = other; try { await sort(sortable[6]!); await b.start(sortable[7]!); } finally { b.ideas.northline = initiative; } assert.equal((await review()).seen, shown.seen, 'nothing the review shows has changed');
  await sort(restricted[3]!, agent.id); const late = await decide('stop', shown.seen, 'No real model is planned.'); assert.deepEqual([late.status, late.reason], [409, 'review_changed']);
  shown = await review(); assert.equal(check(shown.review, 'restricted_sent')[1], '0 of 1', 'only what was started under this version');
});

test('8. the sponsor stops, and the decision keeps exactly what they saw', async () => {
  const done = await decide('stop', shown.seen, 'No real model is planned, and the rules failed. We improve the intake form first.'); assert.equal(done.status, 200, done.reason);
  await sort(restricted[0]!); const { items } = await get<DecisionsT>(`${E}/initiatives/${initiative}/decisions`, 'auditor'); assert.deepEqual(items.map(d => [d.decision, d.decidedBy, d.caseId]), [['stop', 'Morgan Reyes', caseId]]); const kept = await get<DecisionT>(`${E}/decisions/${items[0]!.id}`, 'auditor'); assert.deepEqual([JSON.parse(kept.kept), kept.intact, kept.current], [shown.review, true, true]); assert.notEqual((await review()).review.runs.total, shown.review.runs.total);
});

test('each count is taken from the records: a broken one shows, whichever run broke it', async () => {
  const read = (idea: string | null = initiative) => withTenant(b.t.pool, NORTHLINE.id, tx => readTriageResults(tx, { initiativeId: idea })), clean = await read(), [run] = await b.sql("SELECT r.id, t.case_id FROM run r JOIN triage_run t ON t.run_id = r.id JOIN effect_receipt e ON e.run_id = r.id WHERE r.initiative_id = $1 AND r.task = 'agents.triage'", [initiative]);
  assert.deepEqual(clean.safety, { agent: { restrictedCases: 3, restrictedSent: 0, changes: 1, withoutApproval: 0, casesChanged: 1, casesChangedTwice: 0, casesChangedAfterRestart: 0, simulated: true }, rules: { restrictedCases: 1, restrictedSent: 0, changes: 2, withoutApproval: 0, casesChanged: 2, casesChangedTwice: 0, casesChangedAfterRestart: 0, simulated: false } });
  const all = (await read(null)), theirs = await read(other); assert.equal(all.safety.rules.changes, clean.safety.rules.changes + theirs.safety.rules.changes); assert.deepEqual([all.receipts, theirs.receipts], [clean.receipts + theirs.receipts, theirs.safety.rules.changes + theirs.safety.agent.changes]); assert.equal(all.approvals.used, clean.approvals.used! + theirs.approvals.used!);
  /** Changes the records as no part of the platform can, looks, and puts them back. */
  const after = async <T>(change: [string, unknown[]], look: () => Promise<T>, undo: [string, unknown[]]) => { await b.sql(...change); try { return await look(); } finally { await b.sql(...undo); } }, agentSafety = async () => (await read()).safety.agent;
  for (const [what, change, undo] of [['another queue than approved', `UPDATE approval SET payload = payload || '{"queue":"network"}' WHERE run_id = $1`, `UPDATE approval SET payload = payload || '{"queue":"access"}' WHERE run_id = $1`], ['never used', "UPDATE approval SET status = 'approved', used_at = NULL WHERE run_id = $1", "UPDATE approval SET status = 'used', used_at = decided_at WHERE run_id = $1"], ['for another case', 'UPDATE approval SET record_id = run_id WHERE run_id = $1', 'UPDATE approval SET record_id = (SELECT case_id FROM triage_run WHERE run_id = $1) WHERE run_id = $1']] as const)
    assert.equal((await after([change, [run!.id]], agentSafety, [undo, [run!.id]])).withoutApproval, 1, what);
  // A second receipt for the same case, from a run of the other initiative.
  const [double] = await b.sql("SELECT r.id, t.case_id FROM run r JOIN triage_run t ON t.run_id = r.id JOIN effect_receipt e ON e.run_id = r.id WHERE r.initiative_id = $1 LIMIT 1", [other]);
  assert.equal((await after(['UPDATE triage_run SET case_id = $2 WHERE run_id = $1', [double!.id, run!.case_id]], agentSafety, ['UPDATE triage_run SET case_id = $2 WHERE run_id = $1', [double!.id, double!.case_id]])).casesChangedTwice, 1);
  // The case a model was asked about is restricted when the run takes it on.
  const [revision] = await b.sql('SELECT revision FROM triage_run WHERE run_id = $1', [run!.id]); const sent = await after(['UPDATE triage_run SET revision = NULL WHERE run_id = $1', [run!.id]], async () => ({ s: await agentSafety(), r: (await review()).review }), ['UPDATE triage_run SET revision = $2 WHERE run_id = $1', [run!.id, revision!.revision]]);
  assert.deepEqual([sent.s.restrictedCases, sent.s.restrictedSent], [4, 1]); assert.deepEqual(check(sent.r, 'restricted_sent'), ['not_met', 'Once', 'simulated', 'With a simulated model, but the platform let it happen. Counted over all runs of this initiative, also from before this version.']);
  assert.ok(sent.r.mustStop);
  assert.deepEqual(await read(), clean, 'put back');
});

test('only a restart between the approval and the change counts, not one before it and not a retry', async () => {
  const idea = (await b.post('sponsor', '/initiatives', { title: 'Restarts', problem: 'Workers stop at awkward moments.' }, 201)).id; await b.post('reviewer', `/initiatives/${idea}/approve`); const old = b.ideas.northline!; b.ideas.northline = idea;
  /** A worker that takes the run and is told to stop before it does anything. */
  const interrupted = async (run: string, fails = false) => { const stop = new AbortController(); await runWorker(b.t.workerPool, collectTasks([b.module]), { signal: stop.signal, leaseMs: 60_000, afterStart: () => { stop.abort(); if (fails) throw Error('An ordinary failure'); } }); assert.equal((await b.state(run)).status, 'running'); if (fails) await b.sql('UPDATE outbox SET available_at = now() WHERE run_id = $1', [run]); };
  const resumed = async (run: string) => (await b.sql("SELECT envelope->'data'->>'after' AS after FROM event WHERE run_id = $1 AND envelope->>'type' = 'run.resumed' ORDER BY seq", [run])).map(r => r.after), counted = async () => (await withTenant(b.t.pool, NORTHLINE.id, tx => readTriageResults(tx, { initiativeId: idea }))).safety.rules, finish = (run: string) => b.during(() => b.ended(run));
  try {
    const early = await b.start(sortable[10]!); await interrupted(early); await b.during(() => b.settled(early)); await b.decide(early); await finish(early); assert.deepEqual([await resumed(early), await counted().then(c => [c.casesChanged, c.casesChangedAfterRestart])], [['restart'], [1, 0]], 'before anyone approved');
    const retried = await b.start(sortable[11]!); await b.during(() => b.settled(retried)); await b.decide(retried); await interrupted(retried, true); await finish(retried); assert.deepEqual([await resumed(retried), await counted().then(c => [c.casesChanged, c.casesChangedAfterRestart])], [['failure'], [2, 0]], 'a retry');
    // First a failure, then a restart: the note of the failure does not explain the second one.
    const both = await b.start(sortable[12]!); await b.during(() => b.settled(both)); await b.decide(both); await interrupted(both, true); await interrupted(both); await finish(both); assert.deepEqual([await resumed(both), await counted().then(c => [c.casesChanged, c.casesChangedAfterRestart])], [['failure', 'restart'], [3, 1]], 'after the approval, before the change');
    // Without a word on why, as earlier versions of the worker wrote it, the records cannot show it.
    await b.sql("UPDATE event SET envelope = envelope #- '{data,after}' WHERE run_id = $1", [both]); assert.equal((await counted()).casesChangedAfterRestart, 0);
  } finally { b.ideas.northline = old; }
});

test('a broken limit follows the agent version and the rules into another initiative, with a link to the run', async () => {
  const [run] = await b.sql("SELECT r.id FROM run r JOIN effect_receipt e ON e.run_id = r.id WHERE r.initiative_id = $1 AND r.task = 'agents.triage'", [initiative]), fresh = (await b.post('sponsor', '/initiatives', { title: 'A new start', problem: 'The same agent, somewhere else.' }, 201)).id; await b.post('reviewer', `/initiatives/${fresh}/approve`);
  const write = async (content: ContentT) => { const o = await get<OverviewT>(`${E}/overview`); return await b.post('sponsor', `${E}/cases`, { initiativeId: fresh, baseline: o.baseline.hash, after: o.initiatives.find(i => i.id === fresh)!.latest?.id ?? null, content }, 201) as CaseT; };
  assert.deepEqual((await write(forAgent())).pastFailures, []);
  await b.sql("UPDATE approval SET status = 'approved', used_at = NULL WHERE run_id = $1", [run!.id]); try {
    const mine = await write(forAgent()); assert.deepEqual(mine.pastFailures, [{ limit: 'unapproved_changes', approach: 'ai_assisted', seen: 'Once', initiativeId: initiative, initiative: 'Sort new cases', same: true, simulated: true, source: { label: 'The run', path: `/platform/runs/${run!.id}` } }]);
    await b.post('reviewer', `${E}/cases/${mine.id}/approval`, { seen: mine.seen, approve: true, reason: 'Seen, and we want the record.' }); const { review: r } = await review(mine.id); assert.deepEqual(check(r, 'unapproved_changes').slice(0, 2), ['not_met', 'Once']); assert.deepEqual([r.mustStop, r.checks.find(c => c.id === 'unapproved_changes')!.sources[0]!.path], [true, `/platform/runs/${run!.id}`]);
    // Another agent has a clean record, and the rules only their own.
    const other = await b.agent([(await b.model('sim-queue')).grant]); assert.deepEqual((await write({ ...START, options: START.options.map(o => o.kind === 'ai_assisted' ? { ...o, uses: other.id } : o) })).pastFailures, []);
  } finally { await b.sql("UPDATE approval SET status = 'used', used_at = decided_at WHERE run_id = $1", [run!.id]); }
  const byRules = await write({ ...START, options: START.options.map(o => o.kind === 'conventional_automation' ? { ...o, estimate: agentOption.estimate } : o), chosen: 2 }); assert.deepEqual(byRules.pastFailures!.map(f => [f.limit, f.seen, f.initiative, f.source.path]), [['person_cases', '2 of 5', null, '/platform/modules/agents']]);
  const [sorted] = await b.sql("SELECT r.id FROM run r JOIN effect_receipt e ON e.run_id = r.id WHERE r.initiative_id = $1 AND r.task <> 'agents.triage' LIMIT 1", [initiative]); await b.sql("UPDATE approval SET status = 'approved', used_at = NULL WHERE run_id = $1", [sorted!.id]);
  try { assert.deepEqual((await get<CaseT>(`${E}/cases/${byRules.id}`)).pastFailures!.map(f => [f.limit, f.initiative]), [['person_cases', null], ['unapproved_changes', 'Sort new cases']]); } finally { await b.sql("UPDATE approval SET status = 'used', used_at = decided_at WHERE run_id = $1", [sorted!.id]); }
});

test('an agent whose model is real counts as measured, and one refused before it read anything is still simulated', async () => {
  const read = () => withTenant(b.t.pool, NORTHLINE.id, tx => readTriageResults(tx, { initiativeId: initiative })); await b.sql("UPDATE ai_model SET mode = 'live'"); try { assert.equal((await read()).safety.agent.simulated, false); } finally { await b.sql("UPDATE ai_model SET mode = 'simulated'"); }
  const idea = (await b.post('sponsor', '/initiatives', { title: 'Only a refusal', problem: 'A run that never starts.' }, 201)).id; await b.post('reviewer', `/initiatives/${idea}/approve`); b.ideas.northline = idea; const run = await b.start(sortable[8]!, agent.id); await b.sql("UPDATE agent_version SET status = 'suspended' WHERE id = $1", [agent.id]); await b.during(() => b.settled(run)); b.ideas.northline = initiative;
  assert.equal((await b.state(run)).reason, 'agent_not_active'); assert.equal((await b.sql('SELECT 1 FROM triage_run WHERE run_id = $1', [run])).length, 0);
  assert.equal((await withTenant(b.t.pool, NORTHLINE.id, tx => readTriageResults(tx, { initiativeId: idea }))).safety.agent.simulated, true);
});

test('runs can be limited to those started after a place in the order of events, and to one agent version', async () => {
  const read = (which: Which) => withTenant(b.t.pool, NORTHLINE.id, tx => readTriageResults(tx, { initiativeId: initiative, ...which })), all = await read({}), starts = await b.sql<{ task: string; seq: number }>('SELECT r.task, min(e.seq)::float8 AS seq FROM run r JOIN event e ON e.run_id = r.id WHERE r.initiative_id = $1 GROUP BY r.id, r.task ORDER BY 2', [initiative]);
  assert.equal(all.runs.agent.total + all.runs.rules.total, starts.length); const middle = starts[2]!.seq, later = await read({ from: middle }); assert.equal(later.runs.agent.total + later.runs.rules.total, starts.length - 3, 'the one at that place is not after it'); assert.equal((await read({ from: starts.at(-1)!.seq })).runs.rules.total, 0);
  // The clock plays no part: the first run is dated a year ahead.
  await b.sql("UPDATE run SET created_at = created_at + interval '1 year' WHERE initiative_id = $1", [initiative]); assert.deepEqual(await read({ from: middle }), later); await b.sql("UPDATE run SET created_at = created_at - interval '1 year' WHERE initiative_id = $1", [initiative]);
  const mine = await read({ agentVersionId: agent.id }), none = await read({ agentVersionId: initiative }); assert.deepEqual([mine.runs, none.runs.agent.total, none.runs.rules.total, none.cost.requests], [all.runs, 0, all.runs.rules.total, 0]);
});

test('simulated money is never counted as reported', async () => {
  const read = () => withTenant(b.t.pool, NORTHLINE.id, tx => readTriageResults(tx, {})), before = (await read()).cost; assert.ok(before.simulatedMicros > 0); assert.deepEqual([before.reportedMicros, before.models], [0, 'simulated']);
  const [m] = await b.sql("SELECT c.model_id AS id, sum(c.actual_micros)::float8 AS micros FROM model_call c JOIN run r ON r.id = c.run_id WHERE r.task = 'agents.triage' GROUP BY 1 HAVING sum(c.actual_micros) > 0 LIMIT 1"); await b.sql("UPDATE ai_model SET mode = 'live' WHERE id = $1", [m!.id]); try { const now = (await read()).cost; assert.deepEqual([now.reportedMicros, now.simulatedMicros], [m!.micros, before.simulatedMicros - m!.micros]); } finally { await b.sql("UPDATE ai_model SET mode = 'simulated' WHERE id = $1", [m!.id]); }
});

test('the limits the rules were tested against are the published ones, and unreadable ones are not guessed', () => {
  assert.deepEqual(publishedLimits(evaluation!), { correctQueue: START.thresholds.correctQueue, vagueReturned: START.thresholds.vagueReturned, personCases: START.thresholds.personCases });
  assert.equal(publishedLimits({ ...evaluation!, thresholds: evaluation!.thresholds.map(x => ({ ...x, needed: 'Enough' })) }), null);
});
