// Schedules through the real API and worker: the clock starts runs as a person, under the policy of that moment, and never the same work twice.
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { NORTHLINE } from '../../fixtures/seed.ts';
import { withTenant } from '../../packages/persistence/index.ts';
import { openBench, T } from './bench.ts';
import type { ScheduleT } from './contract.ts';

let b: Awaited<ReturnType<typeof openBench>>, sorter: { agentId: string; id: string };
const S = `${T}/schedules`, list = async (by = 'operator') => ((await b.t.call(b.cookies[by]!, 'GET', S)).body.items as ScheduleT[]);
const due = () => b.sql('UPDATE schedule SET next_at = now()'), tick = async () => { await due(); await b.t.app.tick(); };
const runs = async () => (await b.sql("SELECT r.status, r.reason_code AS reason, u.name AS by, r.input->>'caseId' AS c FROM schedule_run s JOIN run r ON r.id = s.run_id JOIN app_user u ON u.id = r.created_by ORDER BY r.created_at, r.id"));

before(async () => { b = await openBench(); await b.prepare(); sorter = await b.agent([(await b.model('sim-queue')).grant]); });
after(() => b?.close());

test('a schedule starts the oldest waiting work as the person who made it, a batch at a time and each piece once', async () => {
  const cases = await b.cases([{ text: 'Password reset fails' }, { text: 'Printer jams on every page' }, { text: 'A restricted matter', restricted: true }, { text: 'The VPN drops at noon' }]);
  const body = { initiativeId: b.ideas.northline, agentVersionId: sorter.id, everyMinutes: 15, batch: 2 };
  for (const by of ['sponsor', 'reviewer', 'auditor', 'admin']) assert.equal((await b.t.call(b.cookies[by]!, 'POST', S, body)).status, 403, by);
  for (const bad of [{ ...body, everyMinutes: 1 }, { ...body, batch: 11 }]) assert.equal((await b.t.call(b.cookies.operator!, 'POST', S, bad)).status, 422);
  const made = await b.t.call(b.cookies.operator!, 'POST', S, body); assert.equal(made.status, 201, made.reason); assert.equal((await b.t.call(b.cookies.operator!, 'POST', S, body)).status, 409, 'one for each agent version');
  const [s] = made.body.items as ScheduleT[]; assert.deepEqual([s!.createdBy, s!.enabled, s!.started, s!.waiting, s!.lastAt, s!.agent.version], ['Casey Lin', true, 0, 3, null, 1], 'the restricted one is not waiting for an agent');
  await b.t.app.tick(); await Promise.all([b.t.app.tick(), b.t.app.tick()]);
  const first = await runs(), open = [cases[0], cases[1], cases[3]]; assert.deepEqual(first.map(r => [r.status, r.by, open.includes(r.c)]), [['queued', 'Casey Lin', true], ['queued', 'Casey Lin', true]], 'a second look before the next time starts nothing'); assert.notEqual(first[0]!.c, first[1]!.c);
  let [now] = await list(); assert.deepEqual([now!.started, now!.waiting, now!.lastStarted], [2, 1, 2]); assert.ok(Date.parse(now!.nextAt) - Date.now() > 14 * 60_000);
  assert.deepEqual((await b.sql("SELECT d.action, d.outcome FROM policy_decision d JOIN run r ON r.correlation_id = d.correlation_id JOIN schedule_run s ON s.run_id = r.id ORDER BY d.ctid")).map(d => `${d.action} ${d.outcome}`), ['run.start allow', 'case.triage allow', 'run.start allow', 'case.triage allow'], 'each start is decided and recorded like one by hand');
  await tick(); await tick(); assert.deepEqual((await runs()).map(r => r.c).sort(), [...open].sort(), 'the rest, and the restricted one never'); [now] = await list(); assert.deepEqual([now!.started, now!.waiting, now!.lastStarted, now!.enabled], [3, 0, 0, true]);
  // The runs are ordinary runs: the worker does them and they wait for a person.
  await b.during(async () => { for (const r of await b.sql('SELECT run_id FROM schedule_run')) await b.settled(r.run_id); }); assert.deepEqual((await runs()).map(r => r.status), ['waiting', 'waiting', 'waiting']);
});

test('pausing stops it, and a start that is refused pauses it with the reason', async () => {
  const [s] = await list(), [extra] = await b.cases([{ text: 'Laptop will not charge' }]);
  assert.equal((await b.t.call(b.cookies.auditor!, 'POST', `${S}/${s!.id}/pause`)).status, 403); assert.equal((await b.t.call(b.cookies.operator!, 'POST', `${S}/${s!.id}/pause`)).status, 200); assert.equal((await b.t.call(b.cookies.operator!, 'POST', `${S}/${s!.id}/pause`)).status, 409);
  await tick(); assert.equal((await runs()).length, 3, 'nothing while paused');
  assert.equal((await b.t.call(b.cookies.operator!, 'POST', `${S}/${s!.id}/resume`)).status, 200);
  // The person who made it is an auditor now, and an auditor may not start a run.
  const casey = NORTHLINE.users.find(u => u.role === 'operator')!.id; await b.sql("UPDATE membership SET role = 'auditor' WHERE user_id = $1", [casey]);
  try { await b.t.app.tick(); } finally { await b.sql("UPDATE membership SET role = 'operator' WHERE user_id = $1", [casey]); b.cookies.operator = await b.t.as('operator'); }
  const [paused] = await list(); assert.deepEqual([paused!.enabled, paused!.pausedReason, paused!.lastStarted], [false, 'role_not_permitted', 0]);
  assert.deepEqual((await b.sql("SELECT r.status, r.reason_code FROM run r WHERE r.input->>'caseId' = $1", [extra])).map(r => [r.status, r.reason_code]), [['denied', 'role_not_permitted']], 'the refusal is on record, as for a start by hand');
  await tick(); assert.equal((await b.sql("SELECT 1 FROM run r WHERE r.input->>'caseId' = $1", [extra])).length, 1, 'and it is not tried again until someone resumes it');
  await b.sql("UPDATE outbox SET status = 'dead' WHERE status = 'pending'");
});

test('another organization neither sees nor moves a schedule, and the worker cannot touch one', async () => {
  const [s] = await list(); assert.deepEqual((await b.t.call(b.cookies['harbor operator']!, 'GET', S)).body.items, []); assert.equal((await b.t.call(b.cookies['harbor operator']!, 'POST', `${S}/${s!.id}/resume`)).status, 404);
  assert.equal((await b.t.call(b.cookies['harbor operator']!, 'POST', S, { initiativeId: b.ideas.northline, agentVersionId: sorter.id, everyMinutes: 15, batch: 1 })).status, 404);
  for (const sql of ['SELECT 1 FROM schedule', 'UPDATE schedule SET enabled = true', 'SELECT * FROM due_schedules()']) await assert.rejects(withTenant(b.t.workerPool, NORTHLINE.id, tx => tx.query(sql)), /permission denied/, sql);
});
