// Changes a person must approve, through the real API, worker and database. The task that asks is a test task.
import assert from 'node:assert/strict';
import test, { after, before, beforeEach } from 'node:test';
import { runWorker } from '../apps/worker/worker.ts';
import { HARBOR, NORTHLINE, POLICY } from '../fixtures/seed.ts';
import type { ApprovalsT, ApprovalT } from '../modules/governance/contract.ts';
import { z } from 'zod';
import { CallRefused, checkModules, collectTasks, defineChange, type OutsideCall, type SteppedTask } from '../packages/module-kit/index.ts';
import { visible } from '../packages/module-kit/visible.ts';
import { withTenant } from '../packages/persistence/index.ts';
import { waitFor } from '../scripts/local.ts';
import { approvalModule, GRANT, setCategory, setCategoryTask } from './approval-module.ts';
import { openTestApi } from './support.ts';

let t: Awaited<ReturnType<typeof openTestApi>>, idea: string, n = 0;
const G = '/modules/governance', id = (role: string) => NORTHLINE.users.find(u => u.role === role)!.id, SECRET = 'Zebra password 4471';
type Reply = Awaited<ReturnType<typeof t.call>>;
const sql = async <T = any>(text: string, values: unknown[] = []) => (await t.owner.query(text, values)).rows as T[];
const work = (task: SteppedTask = setCategoryTask()) => { const stop = new AbortController(), done = runWorker(t.workerPool, collectTasks([approvalModule(task)]), { signal: stop.signal, leaseMs: 60_000 }); return async () => { stop.abort(); await done; }; };
const during = async <T>(run: () => Promise<T>, task?: SteppedTask) => { const stop = work(task); try { return await run(); } finally { await stop(); } };
async function newCase() { const [row] = await sql("INSERT INTO service_case VALUES (gen_random_uuid(),$1,$2,'device',$3) RETURNING id", [NORTHLINE.id, `T-${++n}`, SECRET]); return row.id as string; }
/** Queues a run that asks to move one case to the network queue. The API does not know the test task, so it is set directly. */
async function queue(input: object = {}, cookie?: string) {
  const run = (await t.call(cookie ?? await t.as('operator'), 'POST', '/runs', { initiativeId: idea })).body.id as string, caseId = await newCase();
  await sql("UPDATE run SET task='data.set_category', input=$2 WHERE id=$1", [run, { caseId, category: 'network', ...input }]);
  return { run, caseId };
}
const state = async (run: string) => (await sql('SELECT status, reason_code AS reason, (SELECT count(*)::int FROM effect_receipt WHERE run_id=r.id) AS receipts FROM run r WHERE id=$1', [run]))[0]!;
const approval = async (run: string) => (await sql('SELECT id, status, void_reason, payload_hash AS hash FROM approval WHERE run_id=$1', [run]))[0]!;
const category = async (caseId: string) => (await sql('SELECT category FROM service_case WHERE id=$1', [caseId]))[0]!.category;
const until = (run: string, status: string) => waitFor(`${run} to be ${status}`, async () => (await state(run)).status === status);
const ended = (run: string) => waitFor('the run to end', async () => !['queued', 'running', 'waiting'].includes((await state(run)).status));
const decide = async (cookie: string, run: string, approve = true, over: object = {}) => { const a = await approval(run); return t.call(cookie, 'POST', `${G}/approvals/${a.id}/decide`, { approve, reason: 'Read the case', payloadHash: a.hash, ...over }); };
const list = async (cookie: string) => (await t.call(cookie, 'GET', `${G}/approvals`)).body as ApprovalsT;
const decisions = async (r: Reply) => (await sql("SELECT action || ' ' || outcome || ' ' || reason_code AS d FROM policy_decision WHERE correlation_id=$1", [r.correlationId])).map(x => x.d);
const refused = async (r: Reply, status: number, reason: string) => { assert.deepEqual([r.status, r.reason], [status, reason]); assert.deepEqual(await decisions(r), [`approval.decide deny ${reason}`]); };
/** In the order they were saved, by transaction, then by place. This computer's clock can step back, and space in the table is used again. */
const ofRun = async (run: string) => (await sql("SELECT action || ' ' || outcome || ' ' || reason_code AS d FROM policy_decision WHERE correlation_id=(SELECT correlation_id FROM run WHERE id=$1) ORDER BY xmin::text::bigint, ctid", [run])).map(x => x.d);
/** A run that waits, with no worker running afterwards. */
async function waiting(input: object = {}, cookie?: string) { const q = await queue(input, cookie); await during(() => until(q.run, 'waiting')); return q; }
async function approved(input: object = {}) { const q = await waiting(input); assert.equal((await decide(await t.as('reviewer'), q.run)).status, 200); return q; }
/** Nothing was changed, and the run says why. */
async function nothing({ run, caseId }: { run: string; caseId: string }, reason: string, from = 'device') {
  await during(() => ended(run)); assert.deepEqual(await state(run), { status: 'cancelled', reason, receipts: 0 }); assert.equal(await category(caseId), from);
  assert.ok(!['waiting', 'approved', 'used'].includes((await approval(run)).status), 'no approval is left open');
}
/** As if an hour had passed since it was asked for. */
const hourAgo = (run: string) => sql("UPDATE approval SET requested_at = requested_at - interval '1 hour', decided_at = decided_at - interval '1 hour', expires_at = expires_at - interval '1 hour' WHERE run_id=$1", [run]);
async function withRole<T>(who: string, role: string, run: (cookie: string) => Promise<T>) {
  await sql('UPDATE membership SET role=$2 WHERE user_id=$1', [id(who), role]);
  try { return await run(await t.as(who)); } finally { await sql('UPDATE membership SET role=$2 WHERE user_id=$1', [id(who), who]); }
}
const SPEC = { purpose: 'Suggests a queue for a service case', instructions: 'Read one case.', riskTier: 'R2', models: ['local-small'], tools: ['case.read'], maxClassification: 'internal', budgetCents: 50, memoryDays: 0, stopConditions: 'After 5 steps.', suite: { name: 'Triage set', criticalCases: 1, qualityCases: 1, qualityNeeded: 1 } };
/** An active agent version. Whoever writes it also owns it. */
async function agent(by = 'sponsor') {
  const author = await t.as(by), made = (await t.call(author, 'POST', `${G}/agents`, { name: `helper-${++n}`, spec: SPEC })).body as { agentId: string; id: string };
  const e = (await t.call(author, 'POST', `${G}/agent-versions/${made.id}/evaluations`, { criticalPassed: 1, qualityPassed: 1, limitations: 'Few cases.', evidence: 'Notes' })).body.id;
  assert.equal((await t.call(await t.as('reviewer'), 'POST', `${G}/agent-versions/${made.id}/activate`, { evaluationId: e, replaces: null })).status, 200);
  return made;
}
/** Gives the organization a new active policy with the same rules. */
const newPolicy = async (rules: object = POLICY) => { await sql('UPDATE policy_version SET active=false WHERE tenant_id=$1 AND active', [NORTHLINE.id]); await sql('INSERT INTO policy_version (tenant_id,version,rules,active) SELECT $1, max(version)+1, $2, true FROM policy_version WHERE tenant_id=$1', [NORTHLINE.id, rules]); };
const stopAndResume = async () => { assert.equal((await t.call(await t.as('admin'), 'POST', `${G}/stop`, { reason: 'Drill' })).status, 200); assert.equal((await t.call(await t.as('reviewer'), 'POST', `${G}/resume`)).status, 200); };

before(async () => {
  t = await openTestApi(); await t.owner.query(GRANT);
  idea = (await t.call(await t.as('sponsor'), 'POST', '/initiatives', { title: 'Cleaner queues', problem: 'Cases wait in the wrong queue.' })).body.id;
  await t.call(await t.as('reviewer'), 'POST', `/initiatives/${idea}/approve`);
});
// What an earlier test left would fill the lists, which are short on purpose.
beforeEach(async () => { await sql("UPDATE outbox SET status='dead' WHERE status='pending'"); await sql("UPDATE run SET status='cancelled' WHERE status='waiting'"); await sql('DELETE FROM approval'); });
after(() => t?.close());

test('S06: a run waits, a person sees the exact change and approves it, and it is made once', async () => {
  const q = await waiting(), reviewer = await t.as('reviewer');
  assert.deepEqual(await state(q.run), { status: 'waiting', reason: 'approval_required', receipts: 0 }); assert.equal(await category(q.caseId), 'device');
  const seen = (await list(reviewer)).waiting!.find(a => a.runId === q.run)!;
  assert.deepEqual([seen.action, seen.recordId, seen.payload, seen.source, seen.requestedBy, seen.agent, seen.status], ['data.import', q.caseId, { reference: `T-${n}`, category: 'network' }, SECRET, 'Casey Lin', null, 'waiting']);
  assert.ok(new Date(seen.expiresAt).getTime() - new Date(seen.requestedAt).getTime() <= 1_800_000);
  const r = await decide(reviewer, q.run); assert.equal(r.status, 200); assert.deepEqual(await decisions(r), ['approval.decide allow permitted']);
  await during(() => ended(q.run));
  assert.deepEqual(await state(q.run), { status: 'completed', reason: null, receipts: 1 }); assert.equal(await category(q.caseId), 'network'); assert.equal((await approval(q.run)).status, 'used');
  assert.deepEqual(await ofRun(q.run), ['run.start allow permitted', 'data.import review approval_required', 'data.import allow permitted']);
  const events = await sql("SELECT envelope->>'type' AS t, envelope->'data' AS d, envelope->>'actorId' AS actor FROM event WHERE run_id=$1 ORDER BY seq", [q.run]);
  assert.deepEqual(events.map(e => e.t), ['run.queued', 'run.started', 'approval.requested', 'approval.approved', 'run.continued', 'effect.committed', 'run.completed']);
  assert.deepEqual([events[3]!.actor, events[5]!.d.approvalId], [id('reviewer'), seen.id], 'the receipt names its approval');
  const mine = (await list(await t.as('operator'))).mine.find(a => a.runId === q.run)!; assert.deepEqual([mine.status, mine.approver, mine.reason], ['used', 'Jordan Blake', 'Read the case']);
  // What the case says is shown to the approver, and kept nowhere else.
  for (const [table, column] of [['event', 'envelope'], ['policy_decision', 'policy_decision'], ['idempotency', 'idempotency'], ['run', 'run'], ['outbox', 'outbox']] as const) assert.equal((await sql(`SELECT 1 FROM ${table} WHERE ${column}::text LIKE '%Zebra%'`)).length, 0, table);
});

test('a rejected change is not made, and the task is not asked again', async () => {
  const q = await waiting(); assert.equal((await decide(await t.as('reviewer'), q.run, false)).status, 200);
  let asked = 0; await during(() => ended(q.run), setCategoryTask({}, () => { asked++; throw Error('not again'); }));
  assert.deepEqual([asked, await state(q.run), (await approval(q.run)).status], [0, { status: 'cancelled', reason: 'approval_rejected', receipts: 0 }, 'rejected']); assert.equal(await category(q.caseId), 'device');
  assert.equal((await ofRun(q.run)).at(-1), 'data.import deny approval_rejected');
});

test('waiting runs hold no worker, no connection and no attempts, and outlive a restart', async () => {
  const many: { run: string }[] = []; for (let i = 0; i < 12; i++) many.push(await queue());
  const last = await queue();
  await during(async () => {
    for (const q of [...many, last]) await until(q.run, 'waiting');
    const plain = (await t.call(await t.as('operator'), 'POST', '/runs', { initiativeId: idea })).body.id; await until(plain, 'completed');
    await waitFor('idle connections', async () => t.workerPool.idleCount === t.workerPool.totalCount);
  });
  const jobs = await sql('SELECT attempts, claim, available_at > now() + interval \'20 minutes\' AS later FROM outbox WHERE run_id = ANY($1)', [many.map(q => q.run)]);
  assert.ok(jobs.every(j => j.attempts === 0 && Number(j.claim) === 1 && j.later), JSON.stringify(jobs));
  // Woken with nothing decided, as after a delayed job: it goes back to sleep and says nothing.
  await sql('UPDATE outbox SET available_at=now() WHERE run_id=$1', [last.run]);
  await during(async () => { await waitFor('a second look', async () => Number((await sql('SELECT claim FROM outbox WHERE run_id=$1', [last.run]))[0].claim) >= 2); await waitFor('sleep', async () => (await sql("SELECT 1 FROM outbox WHERE run_id=$1 AND attempts=0 AND available_at > now() + interval '20 minutes'", [last.run])).length); });
  assert.equal((await state(last.run)).status, 'waiting'); assert.equal((await sql("SELECT 1 FROM event WHERE run_id=$1", [last.run])).length, 3);
  assert.equal((await decide(await t.as('reviewer'), last.run)).status, 200); await during(() => until(last.run, 'completed'));
});

test('S12: an approval that ran out, before or after the decision, changes nothing', async () => {
  const early = await waiting(), late = await approved(), reviewer = await t.as('reviewer');
  for (const q of [early, late]) await hourAgo(q.run); await sql('UPDATE outbox SET available_at = now() WHERE run_id=$1', [early.run]);
  assert.equal((await list(reviewer)).settled!.find(a => a.runId === early.run)!.status, 'expired', 'shown as ended before a worker gets to it');
  await refused(await decide(reviewer, early.run), 409, 'approval_expired');
  for (const q of [early, late]) { await nothing(q, 'approval_expired'); assert.equal((await approval(q.run)).status, 'expired'); assert.equal((await ofRun(q.run)).at(-1), 'data.import deny approval_expired'); }
  await refused(await decide(reviewer, early.run), 409, 'approval_expired');
});

test('a clock that steps back neither ends an approval nor hides that one ended', async () => {
  const q = await waiting(); await sql("UPDATE approval SET requested_at = requested_at + interval '3 seconds', expires_at = expires_at + interval '3 seconds' WHERE run_id=$1", [q.run]);
  assert.equal((await decide(await t.as('reviewer'), q.run)).status, 200); await during(() => until(q.run, 'completed'));
  const late = await waiting(); await hourAgo(late.run); await sql('UPDATE outbox SET available_at = now() WHERE run_id=$1', [late.run]); await nothing(late, 'approval_expired');
  await sql("UPDATE approval SET requested_at = requested_at + interval '1 hour', expires_at = expires_at + interval '1 hour' WHERE run_id=$1", [late.run]);
  await refused(await decide(await t.as('reviewer'), late.run), 409, 'approval_expired');
});

test('S12: a record, change, agent or policy that is different from what was approved is refused', async () => {
  const record = await approved(); await sql("UPDATE service_case SET summary = 'Edited since' WHERE id=$1", [record.caseId]); await nothing(record, 'approval_mismatch');
  const gone = await approved(); await sql('DELETE FROM service_case WHERE id=$1', [gone.caseId]); await during(() => ended(gone.run)); assert.deepEqual(await state(gone.run), { status: 'cancelled', reason: 'facts_missing', receipts: 0 });
  for (const other of [(c: string) => setCategory.propose(c, { reference: `T-${n}`, category: 'access' }), (c: string) => setCategory.propose(c, { reference: 'T-0', category: 'network' })]) {
    const q = await approved(); await during(() => ended(q.run), setCategoryTask({}, () => other(q.caseId))); await nothing(q, 'approval_mismatch');
  }
  const elsewhere = await approved(), second = await newCase(); await during(() => ended(elsewhere.run), setCategoryTask({}, () => setCategory.propose(second, { reference: `T-${n - 1}`, category: 'network' }))); await nothing(elsewhere, 'approval_mismatch');
  const byAgent = await approved({ agentVersionId: (await agent()).id }), { rows: [r] } = await t.owner.query('SELECT payload FROM approval WHERE run_id=$1', [byAgent.run]);
  await during(() => ended(byAgent.run), setCategoryTask({}, () => setCategory.propose(byAgent.caseId, r.payload))); await nothing(byAgent, 'approval_mismatch');
  const stored = await approved(); await sql(`UPDATE approval SET payload = payload || '{"category":"access"}' WHERE run_id=$1`, [stored.run]); await nothing(stored, 'approval_mismatch');
  const policy = await approved(); await newPolicy(); await nothing(policy, 'approval_mismatch');
});

test('a stop, a suspension or a role change ends unused approvals for good, even if it is undone at once', async () => {
  const change: [string, string, () => Promise<unknown>][] = [
    ['stop', 'platform_stopped', stopAndResume],
    ['policy', 'approval_mismatch', newPolicy],
    ['requester\'s role', 'approval_revoked', () => withRole('operator', 'auditor', async () => {})],
    ['requester suspended', 'approval_revoked', async () => { await sql("UPDATE membership SET status='suspended' WHERE user_id=$1", [id('operator')]); await sql("UPDATE membership SET status='active' WHERE user_id=$1", [id('operator')]); }],
    ['requester\'s account suspended', 'approval_revoked', async () => { await sql("UPDATE app_user SET status='suspended' WHERE id=$1", [id('operator')]); await sql("UPDATE app_user SET status='active' WHERE id=$1", [id('operator')]); }],
  ];
  for (const [what, reason, happen] of change) {
    const open = await waiting(), yes = await approved(); await happen();
    for (const q of [open, yes]) assert.deepEqual([(await approval(q.run)).status, (await approval(q.run)).void_reason], ['void', reason], what);
    await refused(await decide(await t.as('reviewer'), open.run), 409, 'approval_used'); await nothing(open, reason); await nothing(yes, reason);
  }
  const mine = await approved(); await withRole('reviewer', 'admin', async () => {}); await nothing(mine, 'approval_revoked');
  const left = await approved(); await sql("UPDATE membership SET status='suspended' WHERE user_id=$1", [id('reviewer')]); await sql("UPDATE membership SET status='active' WHERE user_id=$1", [id('reviewer')]); await nothing(left, 'approval_revoked');
  // The run's own reasons come first while the change lasts.
  const stopped = await approved(); await t.call(await t.as('admin'), 'POST', `${G}/stop`, { reason: 'Drill' }); await nothing(stopped, 'platform_stopped'); await t.call(await t.as('reviewer'), 'POST', `${G}/resume`);
  const gone = await waiting(); await withRole('operator', 'auditor', () => nothing(gone, 'role_not_permitted'));
});

test('an approval survives a session that ends, and a policy that takes deciding from the approver\'s role ends it', async () => {
  const q = await approved(); await sql('UPDATE session SET revoked_at=now() WHERE user_id = ANY($1)', [[id('operator'), id('reviewer')]]); await during(() => until(q.run, 'completed'));
  // The void above would hide the check made at the moment of use, so it is taken away here.
  const late = await approved(); await sql('UPDATE policy_version SET rules = jsonb_set(rules, \'{allow,approval.decide}\', \'["sponsor"]\') WHERE tenant_id=$1 AND active', [NORTHLINE.id]);
  await nothing(late, 'approval_revoked'); await newPolicy();
});

test('only someone who may decide, and neither asked nor wrote the agent, can decide, and only what they saw', async () => {
  const q = await waiting(), reviewer = await t.as('reviewer');
  for (const role of ['admin', 'sponsor', 'operator', 'auditor']) await refused(await decide(await t.as(role), q.run), 403, 'role_not_permitted');
  await refused(await decide(reviewer, q.run, true, { payloadHash: '0'.repeat(64) }), 409, 'approval_mismatch');
  for (const reason of ['', '   ']) assert.equal((await decide(reviewer, q.run, true, { reason })).status, 422);
  const other = await decide(await t.as('reviewer', HARBOR), q.run); assert.deepEqual([other.status, other.reason], [404, 'not_found']);
  assert.equal((await approval(q.run)).status, 'waiting');
  assert.equal((await decide(reviewer, q.run)).status, 200); await refused(await decide(reviewer, q.run, false), 409, 'approval_used');
  // A sponsor may decide under this policy. First they wrote the agent but someone else owns it, then the other way round.
  await newPolicy({ ...POLICY, allow: { ...POLICY.allow, 'approval.decide': ['reviewer', 'sponsor'] } }); const sponsor = await t.as('sponsor');
  const plain = await waiting(); assert.equal((await decide(sponsor, plain.run)).status, 200, 'a sponsor with no part in it may');
  for (const [author, owner] of [['sponsor', 'operator'], ['operator', 'sponsor']] as const) {
    const made = await agent(author); await sql('UPDATE agent SET owner_id=$2 WHERE id=$1', [made.agentId, id(owner)]);
    // Asked by a third person, so only the agent is in the way.
    const byAgent = await withRole('auditor', 'operator', async cookie => {
      const q = await waiting({ agentVersionId: made.id }, cookie), seen = (await list(reviewer)).waiting!.find(a => a.runId === q.run)!;
      assert.deepEqual([seen.agent?.version, seen.agent?.authorId, seen.agent?.ownerId], [1, id(author), id(owner)]);
      await refused(await decide(sponsor, q.run), 403, 'separation_of_duties');
      const open = await approval(q.run); assert.equal(open.status, 'waiting');
      assert.equal((await withTenant(t.pool, NORTHLINE.id, tx => tx.query("SELECT decide_approval($1,$2,true,'x') AS done", [open.id, id('sponsor')]))).rows[0].done, false, 'the database refuses them too');
      // As if both had been missed: the worker still refuses to use it.
      await sql("UPDATE approval SET status='approved', approver_id=$2, reason='x', decided_at=requested_at WHERE run_id=$1", [q.run, id('sponsor')]); await nothing(q, 'separation_of_duties'); return q;
    });
    assert.equal((await approval(byAgent.run)).status, 'void');
  }
  await newPolicy();
  // Someone who asked and later became a reviewer: the role change ends the request, so their own row is put back for this check.
  const own = await waiting(); await withRole('operator', 'reviewer', async cookie => { await sql("UPDATE approval SET status='waiting', void_reason=NULL WHERE run_id=$1", [own.run]); await refused(await decide(cookie, own.run), 403, 'separation_of_duties'); });
});

test('suspending or replacing an agent, or its owner leaving, ends what it proposed', async () => {
  const a = await agent(), open = await waiting({ agentVersionId: a.id }), yes = await approved({ agentVersionId: a.id });
  assert.equal((await t.call(await t.as('admin'), 'POST', `${G}/agents/${a.agentId}/suspend`, { reason: 'Odd answers' })).status, 200);
  for (const q of [open, yes]) { assert.equal((await approval(q.run)).void_reason, 'agent_not_active'); await nothing(q, 'agent_not_active'); }
  const none = await queue({ agentVersionId: a.id }); await during(() => ended(none.run)); assert.deepEqual(await state(none.run), { status: 'cancelled', reason: 'agent_not_active', receipts: 0 }); assert.equal(await approval(none.run), undefined, 'nobody is asked');
  const b = await agent(), owned = await approved({ agentVersionId: b.id }); await withRole('sponsor', 'auditor', () => nothing(owned, 'agent_not_active'));
});

test('S13: an approval is used once, whoever tries at the same time', async () => {
  const q = await approved(), { id: a } = await approval(q.run);
  const tries = await Promise.all(Array.from({ length: 4 }, () => withTenant(t.workerPool, NORTHLINE.id, async tx => { const done = (await tx.query('SELECT use_approval($1) AS used', [a])).rows[0].used; await new Promise(r => setTimeout(r, 50)); return done; })));
  assert.equal(tries.filter(Boolean).length, 1); await during(() => ended(q.run));
  assert.deepEqual([await state(q.run), await category(q.caseId)], [{ status: 'cancelled', reason: 'approval_used', receipts: 0 }, 'device'], 'a worker that comes later changes nothing');
  // Two workers after the same approval.
  const twice = await approved(), stops = [work(), work(), work()]; try { await ended(twice.run); } finally { await Promise.all(stops.map(s => s())); }
  assert.deepEqual(await state(twice.run), { status: 'completed', reason: null, receipts: 1 });
});

test('the change, its receipt and the use of the approval are saved together or not at all', async () => {
  const q = await approved(); let tries = 0;
  const flaky = setCategoryTask({ apply: async (c, r, p) => { const receipts = await setCategory.apply(c, r, p); if (++tries === 1) throw Error('lost connection'); return receipts; } });
  await during(async () => { await waitFor('the first try', async () => tries === 1); assert.deepEqual([(await approval(q.run)).status, await category(q.caseId), (await state(q.run)).receipts], ['approved', 'device', 0]); await ended(q.run); }, flaky);
  assert.deepEqual([tries, await state(q.run), await category(q.caseId)], [2, { status: 'completed', reason: null, receipts: 1 }, 'network']);
  // A change so slow that its approval ends meanwhile is undone.
  const slow = await approved(); let ran = 0;
  await during(() => ended(slow.run), setCategoryTask({ apply: async (c, r, p) => { const receipts = await setCategory.apply(c, r, p); ran++; await hourAgo(slow.run); return receipts; } }));
  assert.equal(ran, 1); await nothing(slow, 'approval_expired');
  const lazy = await approved(); await during(() => ended(lazy.run), setCategoryTask({ apply: async () => [] })); assert.deepEqual([(await state(lazy.run)).reason, (await approval(lazy.run)).status], ['task_faulty', 'void'], 'a change without a receipt is not a change');
});

test('races: two approvers, a stop, a suspended agent and the end of the time all leave one clear answer', async () => {
  const reviewer = await t.as('reviewer');
  await withRole('sponsor', 'reviewer', async second => {
    for (let i = 0; i < 6; i++) {
      const q = await waiting(), both = await Promise.all([decide(reviewer, q.run), decide(second, q.run, false)]);
      assert.deepEqual(both.map(r => r.status).sort(), [200, 409]); await refused(both.find(r => r.status === 409)!, 409, 'approval_used');
      await during(() => ended(q.run)); assert.deepEqual([(await state(q.run)).receipts], [both[0]!.status === 200 ? 1 : 0]);
    }
  });
  const admin = await t.as('admin'), outcomes = new Set<string>();
  for (let i = 0; i < 6; i++) {
    const q = await waiting(), stop = work();
    try {
      const [yes, halt] = await Promise.all([decide(reviewer, q.run), (async () => { await new Promise(r => setTimeout(r, i * 4)); return t.call(admin, 'POST', `${G}/stop`, { reason: 'Race' }); })()]);
      const before = (await state(q.run)).receipts; assert.equal(halt.status, 200); await ended(q.run);
      const s = await state(q.run); assert.equal(s.receipts, before, 'nothing is saved after the stop'); outcomes.add(`${yes.status} ${s.status}`);
      assert.ok(s.receipts === 1 ? s.status === 'completed' && yes.status === 200 : s.status === 'cancelled' && s.reason === 'platform_stopped', JSON.stringify([yes.status, yes.reason, s]));
      assert.equal(await category(q.caseId), s.receipts ? 'network' : 'device');
    } finally { await stop(); await t.call(reviewer, 'POST', `${G}/resume`); }
  }
  for (let i = 0; i < 4; i++) {
    const a = await agent(), q = await waiting({ agentVersionId: a.id });
    const [yes, halt] = await Promise.all([decide(reviewer, q.run), t.call(admin, 'POST', `${G}/agents/${a.agentId}/suspend`, { reason: 'Race' })]);
    assert.equal(halt.status, 200); assert.ok(yes.status === 200 || yes.reason === 'approval_used', yes.reason); await nothing(q, 'agent_not_active');
  }
  for (let i = 0; i < 6; i++) {
    const q = await waiting(); await sql("UPDATE approval SET expires_at = clock_timestamp() + interval '60 milliseconds' WHERE run_id=$1", [q.run]); await sql('UPDATE outbox SET available_at = (SELECT expires_at FROM approval a WHERE a.run_id=outbox.run_id) WHERE run_id=$1', [q.run]);
    const stop = work(); await new Promise(r => setTimeout(r, 20 + i * 8)); const yes = await decide(reviewer, q.run); try { await ended(q.run); } finally { await stop(); }
    const s = await state(q.run); assert.ok(yes.status === 200 || yes.reason === 'approval_expired', yes.reason); assert.ok(s.receipts === 1 ? yes.status === 200 : s.reason === 'approval_expired', JSON.stringify([yes.status, s]));
  }
});

test('each person sees what is theirs to see, and a flood hides nobody', async () => {
  // 120 waiting requests from one person, then one from another.
  await sql(`WITH r AS (INSERT INTO run (id,tenant_id,initiative_id,status,trace_id,correlation_id,created_by) SELECT gen_random_uuid(),$1,$2,'waiting','t','flood',$3 FROM generate_series(1,120) RETURNING id)
    INSERT INTO approval (id,tenant_id,run_id,action,record_id,revision,payload,payload_hash,policy_version,requested_by,change_name,change_title) SELECT gen_random_uuid(),$1,id,'data.import',id,'1','{}',repeat('0',64),1,$3,'set_category','Set category' FROM r`, [NORTHLINE.id, idea, id('operator')]);
  const quiet = await withRole('auditor', 'operator', async cookie => { const q = await waiting({}, cookie); await during(() => until(q.run, 'waiting')); return { ...q, own: await list(cookie) }; });
  assert.deepEqual([quiet.own.waiting, quiet.own.settled, quiet.own.mine[0]!.runId], [null, null, quiet.run]); assert.ok(quiet.own.mine.every(a => a.requestedBy === 'Riley Shaw'), 'an operator sees only their own');
  await sql("UPDATE approval SET status='waiting', void_reason=NULL WHERE run_id=$1", [quiet.run]);
  for (const role of ['reviewer', 'auditor', 'admin']) {
    const l = await list(await t.as(role)), from = (name: string) => l.waiting!.filter(a => a.requestedBy === name).length;
    assert.equal(from('Casey Lin'), 5); assert.equal(from('Riley Shaw'), 1, role); assert.ok(l.waiting!.slice(0, 2).some(a => a.requestedBy === 'Riley Shaw'), 'among the first');
    assert.ok(l.more.find(m => m.requestedBy === 'Casey Lin')!.count >= 115);
  }
  assert.equal((await list(await t.as('sponsor'))).waiting, null);
  const far = await list(await t.as('reviewer', HARBOR)); assert.deepEqual([far.waiting, far.more, far.mine, far.settled], [[], [], [], []]);
  await sql("UPDATE run SET status='cancelled' WHERE correlation_id='flood'");
  const l = await list(await t.as('reviewer')); assert.ok(l.settled!.some((a: ApprovalT) => a.requestedBy !== 'Casey Lin') || l.settled!.length === 5);
});

test('neither process can forge or change an approval, and another organization reaches nothing', async () => {
  const q = await waiting(), { id: a } = await approval(q.run), as = (pool: typeof t.pool, text: string, tenant = NORTHLINE.id) => withTenant(pool, tenant, tx => tx.query(text));
  for (const pool of [t.pool, t.workerPool]) for (const set of ["status='approved'", "payload='{}'", "expires_at=now()+interval '1 day'"]) await assert.rejects(as(pool, `UPDATE approval SET ${set}`), /permission denied/);
  await assert.rejects(as(t.pool, 'INSERT INTO approval (id) VALUES (gen_random_uuid())'), /permission denied/); await assert.rejects(as(t.workerPool, `INSERT INTO approval (id,status) VALUES (gen_random_uuid(),'approved')`), /permission denied/);
  await assert.rejects(as(t.workerPool, `SELECT decide_approval('${a}','${id('reviewer')}',true,'x')`), /permission denied/); await assert.rejects(as(t.pool, `SELECT use_approval('${a}')`), /permission denied/);
  await assert.rejects(as(t.pool, `SELECT decide_approval('${a}','${id('operator')}',true,'x')`), /check constraint/, 'the requester, even past the policy');
  assert.equal((await as(t.pool, `SELECT decide_approval('${a}','${id('reviewer')}',true,'x') AS done`, HARBOR.id)).rows[0].done, false);
  assert.equal((await as(t.pool, 'SELECT 1 FROM approval', HARBOR.id)).rowCount, 0); assert.equal((await t.pool.query('SELECT 1 FROM approval')).rowCount, 0);
  assert.equal((await approval(q.run)).status, 'waiting');
});

test('a change that cannot be shown or stored whole is not asked for, and a badly declared one stops startup', async () => {
  for (const payload of [{ reference: 'x'.repeat(8001), category: 'network' }, { reference: 'a\u0000b', category: 'network' }, { reference: 'a', category: 'network', hidden: 1 }]) {
    const q = await queue(); await during(() => ended(q.run), setCategoryTask({}, () => setCategory.propose(q.caseId, payload as never)));
    assert.deepEqual([await state(q.run), await approval(q.run)], [{ status: 'failed', reason: 'proposal_invalid', receipts: 0 }, undefined]);
  }
  const twice = { ...setCategoryTask(), changes: [setCategory, setCategory] }, alike = { ...setCategoryTask(), changes: [setCategory, { ...setCategory, name: 'set_other', title: 'Set Category' }] };
  for (const task of [setCategoryTask({ action: 'data.read' }), setCategoryTask({ action: 'run.start' }), setCategoryTask({ name: 'Bad name' }), setCategoryTask({ title: 'Hid\u2800den' }), alike, twice]) assert.throws(() => checkModules([approvalModule(task)]), /Change/);
  assert.equal(defineChange(setCategory).propose('r', { reference: 'a', category: 'access' }).change, 'set_category');
  // Whoever may not make the change cannot ask for it either.
  const q = await queue(); await during(() => ended(q.run), setCategoryTask({ action: 'mapping.approve' })); assert.deepEqual([(await state(q.run)).status, await approval(q.run)], ['cancelled', undefined]);
});

/** Two changes with the same action and the same payload, which do different things. */
const flagCase = defineChange({ ...setCategory, name: 'flag_case', title: 'Send the case to a manager' });
const either = (which: typeof setCategory) => { const task = setCategoryTask({}, async c => { const { caseId } = c.input as { caseId: string }; const { rows: [r] } = await c.tx.query('SELECT reference, summary FROM service_case WHERE id=$1', [caseId]); return which.propose(caseId, { reference: r.reference, category: 'network' }, { source: r.summary }); }); return { ...task, changes: [setCategory, flagCase] }; };
test('an approval for one change is not used for another with the same action, and a person can tell them apart', async () => {
  const reviewer = await t.as('reviewer'), q = await queue(); await during(() => until(q.run, 'waiting'), either(setCategory)); const other = await queue(); await during(() => until(other.run, 'waiting'), either(flagCase));
  const seen = (await list(reviewer)).waiting!, of = (run: string) => seen.find(a => a.runId === run)!;
  assert.deepEqual([of(q.run).change, of(other.run).change], [{ name: 'set_category', title: 'Set category' }, { name: 'flag_case', title: 'Send the case to a manager' }]); assert.equal(of(q.run).action, of(other.run).action);
  await sql("UPDATE approval SET payload = (SELECT payload FROM approval WHERE run_id=$2) WHERE run_id=$1", [other.run, q.run]);
  await refused(await decide(reviewer, other.run, true, { payloadHash: of(q.run).payloadHash }), 409, 'approval_mismatch'); // The same payload, but another change.
  assert.equal((await decide(reviewer, q.run)).status, 200); await during(() => ended(q.run), either(flagCase));
  assert.deepEqual([await state(q.run), await category(q.caseId), (await approval(q.run)).status], [{ status: 'cancelled', reason: 'approval_mismatch', receipts: 0 }, 'device', 'void']);
  const same = await queue(); await during(() => until(same.run, 'waiting'), either(flagCase)); assert.equal((await decide(reviewer, same.run)).status, 200); await during(() => ended(same.run), either(flagCase)); assert.equal((await state(same.run)).status, 'completed');
  const [e] = await sql("SELECT envelope->'data'->>'change' AS change FROM event WHERE run_id=$1 AND envelope->>'type'='approval.approved'", [same.run]); assert.equal(e.change, 'flag_case');
});

test('an approval given on outdated text is not used', async () => {
  const q = await queue(); let edited = false;
  // Someone edits the case after next() read it and before revision() locks it.
  const task = setCategoryTask({ revision: async (c, id) => { if (!edited) { edited = true; await sql("UPDATE service_case SET summary='Edited in between' WHERE id=$1", [id]); } return setCategory.revision(c, id); } });
  await during(() => until(q.run, 'waiting'), task); const seen = (await list(await t.as('reviewer'))).waiting!.find(a => a.runId === q.run)!;
  assert.equal(seen.source, SECRET, 'the approver was shown the old text'); assert.equal((await decide(await t.as('reviewer'), q.run)).status, 200);
  await nothing(q, 'approval_mismatch');
});

test('once a record is restricted, its approvals show no text and cannot be used', async () => {
  const reviewer = await t.as('reviewer'), done = await approved(); await during(() => until(done.run, 'completed')); const open = await waiting(), other = await waiting(), yes = await approved(), all = [open, yes, done];
  // The way an import does it, as the API. Restricting is allowed only for an internal case.
  await sql("UPDATE service_case SET classification='internal' WHERE id = ANY($1)", [all.map(q => q.caseId)]);
  const names = (await sql('SELECT reference FROM service_case WHERE id = ANY($1)', [all.map(q => q.caseId)])).map(r => r.reference);
  assert.equal((await withTenant(t.pool, NORTHLINE.id, tx => tx.query('SELECT restrict_cases($1)', [names]))).rowCount, 3);
  for (const role of ['reviewer', 'operator', 'auditor', 'admin']) {
    const l = await list(await t.as(role)), rows = [...l.waiting ?? [], ...l.mine, ...l.settled ?? []].filter(a => all.some(q => q.run === a.runId));
    assert.ok(rows.length >= 3, role); for (const a of rows) assert.deepEqual([a.source, a.sourceHidden], [null, true], role);
  }
  assert.equal((await sql('SELECT 1 FROM approval WHERE run_id = ANY($1) AND approval::text LIKE $2', [all.map(q => q.run), '%Zebra%'])).length, 0, 'gone from the database too');
  assert.equal((await list(reviewer)).waiting!.find(a => a.runId === other.run)!.source, SECRET, 'another case is untouched');
  await refused(await decide(reviewer, open.run), 409, 'approval_used'); assert.equal((await approval(done.run)).status, 'used', 'what was done stays on record');
  for (const q of [open, yes]) { assert.equal((await approval(q.run)).void_reason, 'record_restricted'); await nothing(q, 'record_restricted'); }
  // Asking later: never with the text, but a change that quotes nothing can still be asked for.
  const late = await queue(); await sql("UPDATE service_case SET classification='restricted' WHERE id=$1", [late.caseId]); await during(() => ended(late.run));
  assert.deepEqual([await state(late.run), await approval(late.run)], [{ status: 'cancelled', reason: 'record_restricted', receipts: 0 }, undefined]);
  const quiet = await queue(), bare = setCategoryTask({}, () => setCategory.propose(quiet.caseId, { reference: 'a', category: 'network' })); await sql("UPDATE service_case SET classification='restricted' WHERE id=$1", [quiet.caseId]);
  await during(() => until(quiet.run, 'waiting'), bare); assert.equal((await decide(reviewer, quiet.run)).status, 200); await during(() => until(quiet.run, 'completed'), bare);
});

test('a document that becomes restricted takes its text out of approvals as well', async () => {
  const q = await waiting(), other = await waiting(), [doc] = await sql(`WITH d AS (INSERT INTO knowledge_document (id,tenant_id,code,classification,readers,version) VALUES (gen_random_uuid(),$1,'KB-UU-01','internal','{operator}',1) RETURNING id),
    v AS (INSERT INTO knowledge_version (tenant_id,document_id,version,title,source,content_hash,loaded_by) SELECT $1, id, 1, 'Words', 'Words', repeat('0',64), $2 FROM d) SELECT id FROM d`, [NORTHLINE.id, id('operator')]);
  // No task proposes changes to documents yet, so a request about a case is pointed at one.
  await sql('UPDATE approval SET record_id=$2 WHERE run_id=$1', [q.run, doc.id]);
  const text = async (run: string) => (await sql('SELECT source, source_hidden AS hidden, status, void_reason AS reason FROM approval WHERE run_id=$1', [run]))[0];
  assert.equal((await text(q.run)).source, SECRET);
  await withTenant(t.pool, NORTHLINE.id, tx => tx.query('SELECT restrict_document($1)', [doc.id]));
  assert.deepEqual(await text(q.run), { source: null, hidden: true, status: 'void', reason: 'record_restricted' });
  assert.deepEqual(await text(other.run), { source: SECRET, hidden: false, status: 'waiting', reason: null });
});

const locked = () => sql("SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND usename='platform_worker'");
test('restricting a record never blocks with a worker that is ending the same run', async () => {
  const q = await waiting(); await hourAgo(q.run); await sql('UPDATE outbox SET available_at=now() WHERE run_id=$1', [q.run]); const db = await t.owner.connect();
  try {
    await db.query('BEGIN'); await db.query('SELECT 1 FROM approval WHERE run_id=$1 FOR UPDATE', [q.run]);
    await during(async () => { await waitFor('the worker to wait', async () => (await locked()).length); await db.query("UPDATE service_case SET classification='restricted' WHERE id=$1", [q.caseId]); await db.query('COMMIT'); await ended(q.run); });
  } finally { await db.query('ROLLBACK'); db.release(); }
  assert.equal((await state(q.run)).receipts, 0); assert.equal((await sql("SELECT attempts FROM outbox WHERE run_id=$1", [q.run]))[0].attempts, 1, 'the worker was not cut off either');
});

test('what an agent proposed ends for good when its owner loses their role or access', async () => {
  const back: [string, string, string][] = [["UPDATE membership SET role='auditor' WHERE user_id=$1", "UPDATE membership SET role='sponsor' WHERE user_id=$1", 'role'],
    ["UPDATE membership SET status='suspended' WHERE user_id=$1", "UPDATE membership SET status='active' WHERE user_id=$1", 'membership'], ["UPDATE app_user SET status='suspended' WHERE id=$1", "UPDATE app_user SET status='active' WHERE id=$1", 'account']];
  for (const [off, on, what] of back) {
    const a = await agent(), open = await waiting({ agentVersionId: a.id }), plain = await waiting(), yes = await approved({ agentVersionId: a.id }); await sql(off, [id('sponsor')]); await sql(on, [id('sponsor')]);
    for (const q of [open, yes]) { assert.deepEqual([(await approval(q.run)).status, (await approval(q.run)).void_reason], ['void', 'agent_not_active'], what); await nothing(q, 'agent_not_active'); }
    assert.equal((await approval(plain.run)).status, 'waiting', 'a request with no agent is not affected');
  }
});

test('ending a waiting run takes the organization\'s lock first, and a stop at the same moment works', async () => {
  const q = await waiting(), db = await t.owner.connect(); await sql('UPDATE outbox SET available_at=now(), attempts=5 WHERE run_id=$1', [q.run]);
  try {
    await db.query('BEGIN'); await db.query("SELECT set_config('app.tenant_id',$1,true)", [NORTHLINE.id]); await db.query('SELECT lock_organization(true)');
    await during(async () => {
      await waitFor('the worker to wait', async () => (await locked()).length);
      // What a stop needs next is free, because the worker holds neither the run, its job nor its approval.
      for (const lock of ['SELECT 1 FROM run WHERE id=$1', 'SELECT 1 FROM outbox WHERE run_id=$1', 'SELECT 1 FROM approval WHERE run_id=$1']) assert.equal((await db.query(`${lock} FOR UPDATE NOWAIT`, [q.run])).rowCount, 1);
      await db.query('COMMIT'); await ended(q.run);
    });
  } finally { await db.query('ROLLBACK'); db.release(); }
  assert.deepEqual([await state(q.run), (await approval(q.run)).status], [{ status: 'failed', reason: 'attempts_exhausted', receipts: 0 }, 'void']);
  const admin = await t.as('admin'), reviewer = await t.as('reviewer');
  for (let i = 0; i < 8; i++) {
    const many: { run: string }[] = []; for (let k = 0; k < 3; k++) many.push(await queue()); // Before any worker runs: queue() changes the run after the API made it.
    await during(async () => { for (const m of many) await until(m.run, 'waiting'); }); await sql('UPDATE outbox SET available_at=now(), attempts=5 WHERE run_id = ANY($1)', [many.map(m => m.run)]);
    const stops = [work(), work()]; try {
      await new Promise(r => setTimeout(r, i * 5)); assert.equal((await t.call(admin, 'POST', `${G}/stop`, { reason: 'Race' })).status, 200);
      for (const m of many) { await ended(m.run); assert.equal((await approval(m.run)).status, 'void'); }
    } finally { await Promise.all(stops.map(s => s())); await t.call(reviewer, 'POST', `${G}/resume`); }
  }
});

test('a run cannot finish instead of making the change it was given an approval for', async () => {
  const kinds = [async () => ({ receipts: [] }), async () => ({ receipts: [{ kind: 'category_set', result: {} }] })];
  for (const next of kinds) {
    const q = await approved(), task = { ...setCategoryTask(), next } as SteppedTask; await during(() => ended(q.run), task);
    assert.deepEqual([await state(q.run), await category(q.caseId), (await approval(q.run)).void_reason], [{ status: 'failed', reason: 'approval_not_used', receipts: 0 }, 'device', 'approval_not_used']);
  }
  const halted = await approved(), base = setCategoryTask(); await during(() => ended(halted.run), { ...base, next: async () => ({ stop: 'already_sorted', action: 'data.import', recordId: halted.caseId }) });
  assert.deepEqual([await state(halted.run), (await approval(halted.run)).void_reason, (await ofRun(halted.run)).at(-1)], [{ status: 'cancelled', reason: 'already_sorted', receipts: 0 }, 'already_sorted', 'data.import deny already_sorted'], 'a task may still refuse');
  // It may still call out first, and a call that ends the run waits for the organization's lock as well.
  const calling = (send: OutsideCall['send']): SteppedTask => { const base = setCategoryTask(); return { ...base, calls: { ask: { origins: [], timeoutMs: 1000, repeat: 'never', result: z.object({}), send } }, next: async c => 'ask' in c.results ? base.next(c) : { step: 'ask', call: 'ask', request: {} } }; };
  const late = await approved(); await during(() => ended(late.run), calling(async () => ({}))); assert.deepEqual([await state(late.run), (await approval(late.run)).status], [{ status: 'completed', reason: null, receipts: 1 }, 'used']);
  const no = await approved(), db = await t.owner.connect();
  try {
    await during(async () => {
      await waitFor('the worker to wait', async () => (await locked()).length); await new Promise(r => setTimeout(r, 4000)); // Longer than one try, even if this computer's clock steps back meanwhile.
      assert.equal((await db.query('SELECT 1 FROM run WHERE id=$1 FOR UPDATE NOWAIT', [no.run])).rowCount, 1); await db.query('COMMIT'); await ended(no.run);
    }, calling(async () => { await db.query('BEGIN'); await db.query("SELECT set_config('app.tenant_id',$1,true)", [NORTHLINE.id]); await db.query('SELECT lock_organization(true)'); throw new CallRefused('No'); }));
  } finally { await db.query('ROLLBACK'); db.release(); }
  assert.deepEqual([await state(no.run), (await approval(no.run)).status], [{ status: 'failed', reason: 'call_refused', receipts: 0 }, 'void'], 'the outcome is not lost while the organization is busy');
  // Without an approval, finishing with a receipt is ordinary.
  const q = await queue(); await during(() => ended(q.run), { ...setCategoryTask(), next: kinds[1]! } as SteppedTask); assert.equal((await state(q.run)).status, 'completed');
});

test('an approval that ends while it is decided or used is refused, never an error', async () => {
  const q = await waiting(), { id: a } = await approval(q.run);
  // Many tries. After a yes the next one gets a little less time, after a no a little more, so they stay close to the moment that matters on any computer. Each is saved, so the row stays small and quick.
  const db = await t.owner.connect();
  try {
    await db.query("SELECT set_config('app.tenant_id',$1,false)", [NORTHLINE.id]); await db.query('CREATE TEMP TABLE tries (what text, answer boolean)');
    await db.query(`DO $$ DECLARE yes boolean; d int := 300; u int := 300; BEGIN FOR n IN 1..3000 LOOP
      UPDATE approval SET status='waiting', approver_id=NULL, reason=NULL, decided_at=NULL, used_at=NULL, requested_at=clock_timestamp() - interval '20 minutes', expires_at=clock_timestamp() + interval '1 minute' WHERE id='${a}';
      UPDATE approval SET expires_at = clock_timestamp() + d * interval '1 microsecond' WHERE id='${a}';
      yes := decide_approval('${a}','${id('reviewer')}',true,'x'); d := d + CASE WHEN yes THEN -3 ELSE 3 END; INSERT INTO tries VALUES ('decide', yes);
      UPDATE approval SET status='approved', approver_id='${id('reviewer')}', reason='x', decided_at=requested_at, expires_at=clock_timestamp() + interval '1 minute' WHERE id='${a}';
      UPDATE approval SET expires_at = clock_timestamp() + u * interval '1 microsecond' WHERE id='${a}';
      yes := use_approval('${a}'); u := u + CASE WHEN yes THEN -3 ELSE 3 END; INSERT INTO tries VALUES ('use', yes);
      COMMIT;
    END LOOP; END $$`);
    const { rows } = await db.query('SELECT what, count(*) FILTER (WHERE answer)::int AS yes, count(*) FILTER (WHERE NOT answer)::int AS no FROM tries GROUP BY 1 ORDER BY 1');
    for (const r of rows) assert.ok(r.yes > 50 && r.no > 50, JSON.stringify(rows)); assert.equal(rows.length, 2);
  } finally { db.release(true); }
});

test('whatever shows no mark of its own is spelled out, and ordinary text is not', () => {
  const code = (n: number) => String.fromCodePoint(n), hex = (n: number) => `[U+${n.toString(16).toUpperCase().padStart(4, '0')}]`;
  for (const n of [0x3164, 0x115f, 0x2800, 0x34f, 0x1160, 0xffa0, 0x17b4, 0x180b, 0x180e, 0xfe0f, 0xe0100, 0xa0, 0x2003, 0x3000, 0x200b, 0x200d, 0x202e, 0x2066, 0xad, 0xfeff, 0xe0041, 0xfff9, 0xfff0, 0xe000, 0x85, 0x2028, 0x7, 0xd]) assert.equal(visible(`a${code(n)}b`), `a${hex(n)}b`);
  for (const s of ['Laptop, 2nd floor: £40 + 5% "now"?\n\tYes!', 'Zoë naïve Łódź', 'Привет мир', '日本語のテキスト', 'مرحبا', 'हिन्दी', '한국어', '→ ✓ 😀']) assert.equal(visible(s), s);
});
