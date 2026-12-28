// The gateway through the real API and worker, on a private database, against the simulated provider. "Never sent" is read from the provider's own list of requests.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { after, before, beforeEach } from 'node:test';
import { runWorker } from '../../apps/worker/worker.ts';
import { HARBOR, NORTHLINE } from '../../fixtures/seed.ts';
import { checkModules, collectTasks, type PlatformModule, type SteppedTask } from '../../packages/module-kit/index.ts';
import { withTenant } from '../../packages/persistence/index.ts';
import { waitFor } from '../../scripts/local.ts';
import { openTestApi } from '../../tests/support.ts';
import { SAMPLES, TEST_TASK } from './catalog.ts';
import type { BudgetT, CallT, ModelT } from './contract.ts';
import { answerTo, startDouble, type Behaviour } from './double.ts';
import { askModel, modelCalls, problemWith, textHash, type Ask, type ModelResult } from './gateway.ts';
import { createModule } from './index.ts';

const A = '/modules/ai-infrastructure', DOLLAR = 1_000_000;
let t: Awaited<ReturnType<typeof openTestApi>>, double: Awaited<ReturnType<typeof startDouble>>, normal: Behaviour, module: PlatformModule, cookies: Record<string, string>, idea: string, versions = 0;
const MODEL = { provider: 'simulated-a', name: 'sim-answers', location: 'hosted', maxClassification: 'internal', maxInputTokens: 2000, maxOutputTokens: 100, timeoutMs: 400, inputPrice: 3 * DOLLAR, outputPrice: 15 * DOLLAR, fallbackId: null as string | null };
async function model(over: Partial<typeof MODEL> = {}) {
  const made = await t.call(cookies.operator!, 'POST', `${A}/models`, { ...MODEL, version: `v${++versions}`, ...over }); assert.equal(made.status, 201, made.reason);
  const approved = await t.call(cookies.reviewer!, 'POST', `${A}/models/${made.body.id}/approve`); assert.equal(approved.status, 200, approved.reason);
  return made.body.id as string;
}
const budget = async () => (await t.call(cookies.auditor!, 'GET', `${A}/budget`)).body as BudgetT;
async function setBudget(monthlyMicros: number, requestsPerMinute = 1000) { const r = await t.call(cookies.sponsor!, 'POST', `${A}/budget`, { monthlyMicros, requestsPerMinute, expectedVersion: (await budget()).budget?.version ?? 0 }); assert.equal(r.status, 200, r.reason); }
async function start(input: object) { const r = await t.call(cookies.operator!, 'POST', '/runs', { initiativeId: idea, task: TEST_TASK, input }); assert.equal(r.status, 202, r.reason); return r.body.id as string; }
const real = () => module.tasks![TEST_TASK] as SteppedTask;
const work = (task?: SteppedTask) => { const stop = new AbortController(), done = runWorker(t.workerPool, collectTasks([task ? { ...module, tasks: { [TEST_TASK]: task } } : module]), { signal: stop.signal, leaseMs: 60_000 }); return async () => { stop.abort(); await done; }; };
const state = async (run: string) => (await t.owner.query('SELECT status, reason_code AS reason, (SELECT result FROM effect_receipt WHERE run_id=r.id) AS result FROM run r WHERE id=$1', [run])).rows[0];
const ended = (run: string) => waitFor('the run to end', async () => !['queued', 'running'].includes((await state(run)).status));
async function finish(input: object, task?: SteppedTask) { const run = await start(input), stop = work(task); try { await ended(run); return run; } finally { await stop(); } }
const calls = async (run: string) => ((await t.call(cookies.auditor!, 'GET', `${A}/calls`)).body.items as CallT[]).filter(c => c.runId === run).sort((a, b) => a.attempt - b.attempt); // Not by time: this machine's clock can step back.
const short = async (run: string) => (await calls(run)).map(c => `${c.model?.split(' ').slice(0, 2).join(' ')}: ${c.status}${c.reason ? ` ${c.reason}` : ''}`);
const outcome = async (run: string) => { const { status, result } = await state(run); return [status, result?.status, result?.reason, result?.attempts]; };
const denied = async (run: string) => (await t.owner.query("SELECT action || ' ' || reason_code AS d FROM policy_decision WHERE outcome='deny' AND correlation_id=(SELECT correlation_id FROM run WHERE id=$1)", [run])).rows.map(r => r.d);
/** A task that asks for whatever a test needs, as an Agents task would. */
const asking = (ask: Partial<Ask> & { modelId: string }, seen: ModelResult[] = []): SteppedTask => ({ ...(module.tasks![TEST_TASK] as SteppedTask), next: async c => {
  const asked = await askModel(c, { name: 'ask', action: 'model.test', classification: 'internal', text: 'Which team?', ...ask });
  if ('next' in asked) return asked.next;
  seen.push(asked.result); return { receipts: [] };
} });

before(async () => {
  t = await openTestApi(); double = await startDouble({ record: true }); normal = double.behave; module = createModule(double.origin); checkModules([module]);
  cookies = Object.fromEntries(await Promise.all(['admin', 'sponsor', 'reviewer', 'operator', 'auditor'].map(async r => [r, await t.as(r)])));
  idea = (await t.call(cookies.sponsor!, 'POST', '/initiatives', { title: 'Try the gateway', problem: 'Check that model requests are controlled.' })).body.id;
  await t.call(cookies.reviewer!, 'POST', `/initiatives/${idea}/approve`);
});
// Each test starts with an empty record, so an earlier failure cannot pause a provider or use up the budget.
beforeEach(async () => { await t.owner.query('DELETE FROM model_call'); await setBudget(100 * DOLLAR); double.requests.length = 0; double.behave = normal; });
after(async () => { await double?.close(); await t?.close(); });

test('an approved model answers, and the reservation becomes the simulated use', async () => {
  const run = await finish({ modelId: await model(), sample: 'printer' }), [call] = await calls(run);
  assert.deepEqual(await outcome(run), ['completed', 'answered', null, 1]); assert.equal((await state(run)).result.simulated, true);
  const { inputTokens, outputTokens } = answerTo(double.requests[0]!).usage, cost = inputTokens * 3 + outputTokens * 15;
  assert.deepEqual([call!.status, call!.mode, call!.usageSource, call!.inputTokens, call!.outputTokens, call!.actualMicros], ['answered', 'simulated', 'simulated', inputTokens, outputTokens, cost]);
  assert.equal(call!.estimatedMicros, (Buffer.byteLength(SAMPLES.printer.text) + 16) * 3 + 100 * 15); assert.ok(call!.milliseconds! >= 0, 'time taken');
  const { use, leftMicros } = await budget(); assert.deepEqual([use, leftMicros], [{ reserved: 0, unknown: 0, simulated: cost, reported: 0 }, 100 * DOLLAR - cost]);
});

test('refused requests never reach the provider: proposed, withdrawn, unknown and other organizations\' models, and data above the label', async () => {
  const proposed = (await t.call(cookies.operator!, 'POST', `${A}/models`, { ...MODEL, version: 'only proposed' })).body.id, withdrawn = await model(), open = await model({ maxClassification: 'public' });
  await t.call(cookies.admin!, 'POST', `${A}/models/${withdrawn}/withdraw`);
  const elsewhere = (await t.call(await t.as('operator', HARBOR), 'POST', `${A}/models`, { ...MODEL, version: 'x' })).body.id; await t.call(await t.as('reviewer', HARBOR), 'POST', `${A}/models/${elsewhere}/approve`);
  for (const [input, reason] of [[{ modelId: proposed, sample: 'printer' }, 'model_not_approved'], [{ modelId: withdrawn, sample: 'printer' }, 'model_not_approved'], [{ modelId: elsewhere, sample: 'printer' }, 'model_not_approved'],
    [{ modelId: '00000000-0000-4000-8000-00000000dead', sample: 'printer' }, 'model_not_approved'], [{ modelId: open, sample: 'printer' }, 'classification_exceeds_grant'], [{ modelId: await model(), sample: 'health' }, 'classification_exceeds_grant'],
    [{ modelId: await model({ maxInputTokens: 20 }), sample: 'printer' }, 'input_too_long']] as const) {
    const run = await finish(input);
    assert.deepEqual(await outcome(run), ['completed', 'refused', reason, 0]); assert.deepEqual(await denied(run), [`model.test ${reason}`]);
    assert.equal((await calls(run))[0]!.estimatedMicros, 0);
  }
  assert.deepEqual(double.requests, []); assert.deepEqual((await budget()).leftMicros, 100 * DOLLAR);
  assert.deepEqual(await outcome(await finish({ modelId: open, sample: 'greeting' })), ['completed', 'answered', null, 1], 'the same model may see public text');
});

test('S10: the text of a restricted case is in no request and no record, and an internal case may be sent', async () => {
  const csv = readFileSync(new URL('../../docs/scenario/fixtures/intake-export.csv', import.meta.url), 'utf8');
  assert.equal((await t.call(cookies.operator!, 'POST', '/modules/data/imports', { fileName: 'intake.csv', csv })).status, 201);
  const pick = async (level: string) => (await t.owner.query('SELECT id, summary FROM service_case WHERE classification=$1 ORDER BY reference LIMIT 1', [level])).rows[0];
  const restricted = await pick('restricted'), internal = await pick('internal'), modelId = await model();
  assert.deepEqual(await outcome(await finish({ modelId, caseId: restricted.id })), ['completed', 'refused', 'classification_exceeds_grant', 0]); assert.equal(double.requests.length, 0);
  // Even a task that read the text by mistake cannot send it.
  const lines: string[] = [], print = console.log; console.log = (...a) => { lines.push(a.join(' ')); };
  try { await finish({ modelId, sample: 'printer' }, asking({ modelId, classification: 'restricted', text: restricted.summary })); } finally { console.log = print; }
  assert.equal(double.requests.length, 0);
  await finish({ modelId, caseId: internal.id }); assert.deepEqual(double.requests.map(r => r.text), [internal.summary]);
  const holds = async (text: string) => { const found = []; for (const table of ['event', 'policy_decision', 'effect_receipt', 'outside_call', 'outbox', 'run', 'model_call', 'idempotency']) if ((await t.owner.query(`SELECT 1 FROM ${table} x WHERE strpos(x::text, $1) > 0`, [text])).rowCount) found.push(table); return found; };
  assert.deepEqual(await holds(restricted.summary), []); assert.ok(!lines.join().includes(restricted.summary), 'not in the log');
  assert.deepEqual(await holds(SAMPLES.health.text), []); assert.deepEqual(await holds(internal.summary), ['outside_call'], 'the saved request is the only copy');
  assert.deepEqual(await holds('No model read this request'), ['outside_call'], 'and so is the answer');
});

test('S16: with the budget used up nothing is sent and no other model is tried', async () => {
  const fallbackId = await model({ provider: 'simulated-b', location: 'local', inputPrice: 0, outputPrice: 0 }), modelId = await model({ fallbackId });
  const cost = (Buffer.byteLength(SAMPLES.printer.text) + 16) * 3 + 100 * 15;
  await setBudget(cost - 1); let run = await finish({ modelId, sample: 'printer' });
  assert.deepEqual(await outcome(run), ['completed', 'refused', 'budget_exhausted', 0]); assert.deepEqual(await short(run), ['simulated-a sim-answers: refused budget_exhausted']); assert.deepEqual(double.requests, []);
  await setBudget(cost); run = await finish({ modelId, sample: 'printer' }); assert.equal((await outcome(run))[1], 'answered', 'exactly enough is enough');
  run = await finish({ modelId, sample: 'printer' }); assert.equal((await outcome(run))[2], 'budget_exhausted'); assert.equal(double.requests.length, 1);
  await t.owner.query('DELETE FROM model_call'); await setBudget(0); assert.equal((await outcome(await finish({ modelId: fallbackId, sample: 'printer' })))[2], 'budget_exhausted', 'a free model needs a budget too');
  await t.owner.query('DELETE FROM model_budget'); assert.equal((await outcome(await finish({ modelId, sample: 'printer' })))[2], 'budget_exhausted', 'and so does everything when none is set'); assert.equal(double.requests.length, 1);
});

test('many workers at once cannot overspend or pass the rate limit', async () => {
  const modelId = await model({ timeoutMs: 5000 }), cost = (Buffer.byteLength(SAMPLES.printer.text) + 16) * 3 + 100 * 15;
  for (const [money, rate, reason] of [[cost * 3 + 1, 1000, 'budget_exhausted'], [100 * DOLLAR, 3, 'rate_limited']] as const) {
    await t.owner.query('DELETE FROM model_call'); await setBudget(money, rate); double.requests.length = 0;
    // Nothing is answered until every request has been decided, so all reservations are open together.
    const waiting: (() => void)[] = []; double.behave = (asked, io) => { waiting.push(() => io.reply(200, answerTo(asked))); };
    const runs = []; for (let i = 0; i < 8; i++) runs.push(await start({ modelId, sample: 'printer' }));
    const stops = Array.from({ length: 8 }, () => work());
    try {
      await waitFor('every decision', async () => (await t.owner.query('SELECT count(*)::int AS n FROM model_call')).rows[0].n === 8 && waiting.length === 3);
      if (reason === 'budget_exhausted') assert.deepEqual([(await budget()).use.reserved, (await budget()).leftMicros], [cost * 3, 1]);
      waiting.forEach(go => go()); await Promise.all(runs.map(ended));
    } finally { waiting.forEach(go => go()); await Promise.all(stops.map(stop => stop())); }
    const all = await Promise.all(runs.map(outcome)); assert.equal(double.requests.length, 3); assert.equal(all.filter(o => o[1] === 'answered').length, 3); assert.equal(all.filter(o => o[2] === reason).length, 5);
  }
});

test('S15: a failing model is tried twice, then the approved fallback answers', async () => {
  const fallbackId = await model({ provider: 'simulated-b', location: 'local' });
  for (const [name, first] of [['sim-stalls', 'unknown provider_timeout'], ['sim-busy', 'failed provider_busy']] as const) {
    double.requests.length = 0; const run = await finish({ modelId: await model({ name, fallbackId }), sample: 'printer' });
    assert.deepEqual(await outcome(run), ['completed', 'answered', null, 3]); assert.deepEqual(await short(run), [`simulated-a ${name}: ${first}`, `simulated-a ${name}: ${first}`, 'simulated-b sim-answers: answered']);
    assert.equal(new Set(double.requests.map(r => r.key)).size, 3, 'each attempt has its own key'); assert.match((await calls(run))[2]!.fallbackFor!, new RegExp(name));
  }
  await t.owner.query('DELETE FROM model_call'); const alone = await finish({ modelId: await model({ name: 'sim-stalls' }), sample: 'printer' });
  assert.deepEqual(await outcome(alone), ['completed', 'unknown', 'provider_timeout', 2], 'without a fallback it stops');
});

test('a refusal is never a reason to use the fallback, and neither is a fallback that is no longer allowed', async () => {
  const fallbackId = await model({ provider: 'simulated-b' }), refuses = await model({ name: 'sim-refuses', fallbackId });
  let run = await finish({ modelId: refuses, sample: 'printer' }); assert.deepEqual(await outcome(run), ['completed', 'declined', 'provider_refused', 1]); assert.deepEqual((await budget()).use, { reserved: 0, unknown: 0, simulated: 0, reported: 0 });
  await setBudget(100 * DOLLAR, 1); run = await finish({ modelId: refuses, sample: 'printer' }); assert.deepEqual(await short(run), ['simulated-a sim-refuses: refused rate_limited']);
  await setBudget(100 * DOLLAR);
  const busy = await model({ name: 'sim-busy', fallbackId }); double.requests.length = 0;
  await t.call(cookies.reviewer!, 'POST', `${A}/models/${fallbackId}/withdraw`); run = await finish({ modelId: busy, sample: 'printer' });
  assert.deepEqual(await outcome(run), ['completed', 'refused', 'model_not_approved', 2]); assert.deepEqual(double.requests.map(r => r.provider), ['simulated-a', 'simulated-a']);
  // The routes do not allow a wider fallback to be listed, so this one is made in the database.
  await t.owner.query('DELETE FROM model_call'); const wide = await model({ provider: 'simulated-b', location: 'hosted' }), local = await model({ name: 'sim-busy', location: 'local' }); await t.owner.query('UPDATE ai_model SET fallback_id=$2 WHERE id=$1', [local, wide]);
  run = await finish({ modelId: local, sample: 'printer' }); assert.deepEqual((await outcome(run))[2], 'fallback_wider_than_original'); assert.ok(double.requests.every(r => r.provider === 'simulated-a'), 'the fallback was not sent anything');
});

test('after a lost answer the provider is asked what happened, and the work is not repeated', async () => {
  let run = await finish({ modelId: await model({ name: 'sim-drops' }), sample: 'printer' });
  assert.deepEqual(await outcome(run), ['completed', 'answered', null, 1]); assert.equal(double.requests.length, 1); assert.ok((await budget()).use.simulated > 0, 'the found use counts');
  // Nobody can say: the whole estimate stays counted.
  double.behave = (_asked, io) => io.drop(); run = await finish({ modelId: await model(), sample: 'printer' });
  assert.deepEqual(await outcome(run), ['completed', 'unknown', 'connection_lost', 2]); const all = await calls(run);
  assert.equal((await budget()).use.unknown, all[0]!.estimatedMicros * 2); assert.deepEqual([all[0]!.actualMicros, all[0]!.inputTokens], [null, null], 'an unknown use is not shown as zero');
});

test('an answer without a count of tokens keeps its reservation, and one above the reservation is recorded in full', async () => {
  const modelId = await model();
  for (const wrong of [{ answer: 'x' }, { simulated: false, answer: 'x', usage: { inputTokens: 1, outputTokens: 1 } }, { simulated: true, answer: 'x', usage: { inputTokens: -5, outputTokens: 1 } }, { simulated: true, answer: 'x\0', usage: { inputTokens: 1, outputTokens: 1 } }]) {
    await t.owner.query('DELETE FROM model_call'); double.behave = (_a, io) => io.reply(200, wrong);
    const run = await finish({ modelId, sample: 'printer' }); assert.deepEqual(await outcome(run), ['completed', 'unknown', 'result_invalid', 2]); const { use } = await budget(); assert.ok(use.unknown > 0 && use.simulated === 0, 'still counted as an estimate');
  }
  await t.owner.query('DELETE FROM model_call'); double.behave = (_a, io) => io.reply(200, { simulated: true, answer: 'x', usage: { inputTokens: 10_000_000, outputTokens: 10_000_000 } });
  await finish({ modelId, sample: 'printer' }); assert.equal((await budget()).leftMicros, 100 * DOLLAR - 180 * DOLLAR);
  assert.equal((await outcome(await finish({ modelId, sample: 'printer' })))[2], 'budget_exhausted');
});

test('five failures in a row pause the provider, other providers go on, and one attempt tests it later', async () => {
  const fallbackId = await model({ provider: 'simulated-b', location: 'local' }), busy = await model({ name: 'sim-busy' }), good = await model({ fallbackId }), plain = await model();
  for (let i = 0; i < 2; i++) await finish({ modelId: busy, sample: 'printer' });
  assert.deepEqual(await short(await finish({ modelId: busy, sample: 'printer' })), ['simulated-a sim-busy: failed provider_busy', 'simulated-a sim-busy: refused provider_paused']); double.requests.length = 0;
  assert.deepEqual(await outcome(await finish({ modelId: plain, sample: 'printer' })), ['completed', 'refused', 'provider_paused', 0]); assert.equal(double.requests.length, 0);
  assert.deepEqual(await short(await finish({ modelId: good, sample: 'printer' })), ['simulated-a sim-answers: refused provider_paused', 'simulated-b sim-answers: answered']);
  const later = () => t.owner.query("UPDATE model_call SET finished_at = finished_at - interval '40 seconds'"); double.requests.length = 0;
  await later(); assert.deepEqual(await short(await finish({ modelId: busy, sample: 'printer' })), ['simulated-a sim-busy: failed provider_busy', 'simulated-a sim-busy: refused provider_paused'], 'one attempt, then paused again');
  await later(); const waiting: (() => void)[] = []; double.behave = (asked, io) => { waiting.push(() => io.reply(200, answerTo(asked))); }; double.requests.length = 0;
  const slow = await model({ timeoutMs: 10_000 }), runs = [await start({ modelId: slow, sample: 'printer' }), await start({ modelId: slow, sample: 'printer' })], stops = [work(), work()];
  try { await waitFor('one to be refused', async () => (await Promise.all(runs.map(outcome))).some(o => o[2] === 'provider_paused') && waiting.length === 1); waiting[0]!(); await Promise.all(runs.map(ended)); } finally { waiting.forEach(go => go()); await Promise.all(stops.map(s => s())); }
  assert.equal(double.requests.length, 1); double.behave = normal; assert.equal((await outcome(await finish({ modelId: plain, sample: 'printer' })))[1], 'answered', 'an answer ends the pause');
});

test('a stop during a call: the use is still settled, and nothing follows', async () => {
  let go!: () => void; double.behave = (asked, io) => { go = () => io.reply(200, answerTo(asked)); };
  const run = await start({ modelId: await model({ timeoutMs: 10_000 }), sample: 'printer' }), stop = work();
  try {
    await waitFor('the request', async () => double.requests.length === 1); assert.ok((await budget()).use.reserved > 0, 'reserved while open');
    assert.equal((await t.call(cookies.admin!, 'POST', '/modules/governance/stop', { reason: 'During a request' })).status, 200); go(); await ended(run);
    assert.deepEqual([(await state(run)).status, (await state(run)).reason], ['cancelled', 'platform_stopped']); const { use } = await budget(); assert.ok(use.reserved === 0 && use.simulated > 0, 'settled');
    const refused = await t.call(cookies.operator!, 'POST', '/runs', { initiativeId: idea, task: TEST_TASK, input: { modelId: await t.owner.query('SELECT id FROM ai_model LIMIT 1').then(r => r.rows[0].id), sample: 'printer' } });
    assert.deepEqual([refused.status, refused.reason, double.requests.length], [403, 'platform_stopped', 1]);
  } finally { await stop(); await t.call(cookies.reviewer!, 'POST', '/modules/governance/resume'); }
});

test('after a crash during a call: the answer is found, sent again if the provider knows nothing of it, and not sent if the model was withdrawn', async () => {
  /** A run whose worker died after saving the call, as the next worker finds it. */
  async function crashed(modelId: string) {
    let go!: () => void; double.requests.length = 0; double.behave = (asked, io) => { go = () => io.reply(200, answerTo(asked)); };
    const run = await start({ modelId, sample: 'printer' }), first = work(); await waitFor('the request', async () => double.requests.length === 1);
    return { run, go: () => go(), first, again: async () => { await t.owner.query('UPDATE outbox SET available_at=now() WHERE run_id=$1', [run]); const second = work(); try { await ended(run); } finally { await second(); } } };
  }
  const slow = { timeoutMs: 10_000 };
  let c = await crashed(await model(slow)); try { c.go(); await c.again(); } finally { await c.first(); }
  assert.equal(double.requests.length, 1); assert.equal((await outcome(c.run))[1], 'answered'); assert.equal((await calls(c.run)).length, 1);
  // This worker stops before anything leaves it. The double never saw the request, so but a request on its way looks the same. So it is recorded as unknown and stays counted, and a new attempt is decided and reserved.
  double.behave = normal;
  for (const withdraw of [false, true]) {
    let release!: () => void; const never = new Promise<never>((_, reject) => { release = () => reject(Error('Stopped')); }); never.catch(() => {});
    const silent = { ...real(), calls: { model: { ...real().calls.model!, send: () => never } } };
    double.requests.length = 0; const modelId = await model(), run = await start({ modelId, sample: 'printer' }), stuck = work(silent);
    try {
      await waitFor('the saved call', async () => (await calls(run)).length === 1);
      if (withdraw) await t.call(cookies.reviewer!, 'POST', `${A}/models/${modelId}/withdraw`);
      await t.owner.query('UPDATE outbox SET available_at=now() WHERE run_id=$1', [run]); const next = work(); try { await ended(run); } finally { await next(); }
      assert.deepEqual([(await outcome(run)).slice(1, 3), double.requests.length, (await calls(run)).length], withdraw ? [['refused', 'model_not_approved'], 0, 2] : [['answered', null], 1, 2]);
      assert.deepEqual([(await short(run))[0], (await budget()).use.unknown > 0], ['simulated-a sim-answers: unknown interrupted', true]);
    } finally { release(); await stuck(); }
  }
  // Still open at the provider on the last attempt: nobody knows, so it stays counted.
  const withdrawn = await model(slow); c = await crashed(withdrawn);
  try { await t.call(cookies.reviewer!, 'POST', `${A}/models/${withdrawn}/withdraw`); await t.owner.query('UPDATE outbox SET attempts=4 WHERE run_id=$1', [c.run]); await c.again(); } finally { c.go(); await c.first(); }
  assert.deepEqual([(await state(c.run)).status, (await state(c.run)).reason, double.requests.length], ['failed', 'outcome_unknown', 1]); assert.deepEqual(await short(c.run), ['simulated-a sim-answers: unknown outcome_unknown']); assert.ok((await budget()).use.unknown > 0, 'still counted');
});

test('for agents: only granted models are used, the fallback included', async () => {
  const fallbackId = await model({ provider: 'simulated-b', location: 'local' }), modelId = await model({ name: 'sim-busy', fallbackId }), seen: ModelResult[] = [], input = { modelId, sample: 'printer' };
  await finish(input, asking({ modelId, granted: [] }, seen)); assert.equal(double.requests.length, 0); await finish(input, asking({ modelId, granted: [modelId] }, seen)); assert.ok(double.requests.every(r => r.provider === 'simulated-a'), 'the fallback was not sent anything');
  await finish(input, asking({ modelId, granted: [modelId, fallbackId] }, seen)); assert.deepEqual(seen.map(r => [r.status, r.reason]), [['refused', 'model_not_granted'], ['refused', 'model_not_granted'], ['answered', null]]); assert.match(seen[2]!.answer!, /^Simulated answer/);
  await finish(input, asking({ modelId, classification: null }, seen)); assert.equal(seen[3]!.reason, 'classification_unknown');
});

test('the governance decision cases about models, labels and budgets get the expected answer', async () => {
  const { bases, cases } = JSON.parse(readFileSync(new URL('../../docs/governance/fixtures/decision-cases.json', import.meta.url), 'utf8')); let ran = 0; const wrong: string[] = [];
  for (const k of cases) {
    const paths = Object.keys(k.change); if (k.base !== 'call-model' || !paths.length || !paths.every(p => /^(model|budget)\.|^resource\.classification$/.test(p))) continue;
    const q = structuredClone(bases[k.base].request); for (const p of paths) { const [x, y] = p.split('.') as [string, string]; q[x][y] = k.change[p] === '<absent>' ? undefined : k.change[p]; }
    // Decided elsewhere here: which models an agent may use (above), and an amount, which the database computes from the model and cannot be missing or negative.
    if (k.expect.reason === 'model_not_granted' || 'budget.requested' in k.change && typeof q.budget.requested !== 'number' || q.budget.requested <= 0) continue;
    const model = { provider: 'simulated-a', name: 'm', version: '1', status: q.model.approved ? 'approved' : 'proposed', location: q.model.location, maxClassification: q.agent.maxClassification, maxInputTokens: 1000, maxOutputTokens: 1, timeoutMs: 1, fallbackId: null };
    let got = problemWith(model, { classification: q.resource.classification ?? null, text: 'x' }, q.model.fallbackFrom ? { location: q.model.fallbackFrom } : null);
    if (!got && paths.some(p => p.startsWith('budget'))) got = await reserveFor(q.budget.remaining, q.budget.requested);
    ran++;
    // A missing place cannot be saved. The gateway refuses it as a model that is not approved.
    const want = k.expect.reason === 'facts_missing' ? 'model_not_approved' : k.expect.reason; if ((got ?? 'permitted') !== want) wrong.push(`${k.id}: expected ${want}, got ${got}`);
  }
  assert.deepEqual(wrong, []); assert.equal(ran, 24);
});
/** Asks the database directly, and takes it back: a reservation cannot be saved without its call. */
async function reserve(run: string, modelId: string, tokensIn = 1, tokensOut = 1) {
  let answer = ''; const undo = Error('undo');
  await withTenant(t.workerPool, NORTHLINE.id, async tx => { answer = (await tx.query("SELECT reserve_model_call($1,'case',1,$2,$2,'internal',$3,$4,NULL,$5) AS answer", [run, modelId, tokensIn, tokensOut, textHash('x')])).rows[0].answer; throw undo; }).catch(e => { if (e !== undo) throw e; });
  return answer;
}
/** The database's answer with this much left and this much asked. An amount that is not a whole number counts as no budget, or is rounded up. */
async function reserveFor(remaining: unknown, requested: number) {
  await t.owner.query('DELETE FROM model_call'); if (typeof remaining === 'number') await setBudget(remaining); else await t.owner.query('DELETE FROM model_budget');
  const modelId = await model({ inputPrice: 0, outputPrice: DOLLAR }), run = await start({ modelId, sample: 'printer' });
  const answer = await reserve(run, modelId, 1, Math.ceil(requested));
  await t.owner.query("UPDATE outbox SET status='done' WHERE run_id=$1", [run]); return answer === 'permitted' ? null : answer;
}

test('the worker cannot change the record, and one organization cannot see or use another\'s', async () => {
  const modelId = await model(); await finish({ modelId, sample: 'printer' });
  for (const sql of ["UPDATE model_call SET status='failed'", 'DELETE FROM model_call', "INSERT INTO model_call (tenant_id) VALUES (current_tenant())", 'UPDATE model_budget SET monthly_micros=0', "UPDATE ai_model SET status='approved'"]) await assert.rejects(withTenant(t.workerPool, NORTHLINE.id, tx => tx.query(sql)), /permission denied/, sql);
  assert.equal(await withTenant(t.workerPool, HARBOR.id, async tx => (await tx.query('SELECT 1 FROM model_call')).rowCount), 0); const harbor = await t.as('auditor', HARBOR);
  assert.deepEqual((await t.call(harbor, 'GET', `${A}/calls`)).body.items, []); assert.equal((await t.call(harbor, 'GET', `${A}/budget`)).body.budget, null);
  assert.ok(((await t.call(harbor, 'GET', `${A}/models`)).body.items as ModelT[]).every(m => m.id !== modelId), 'not in the other list');
  assert.equal((await t.call(await t.as('reviewer', HARBOR), 'POST', `${A}/models/${modelId}/withdraw`)).status, 404);
});

test('a request that may still be on its way is never recorded as not done, and its connection is closed first', async () => {
  // This provider never answers and always says it has not received anything, as when the request is held up on the way.
  let closed = 0; const atLookup: number[] = [], hold = { drop: false };
  const held = createServer(async (req, res) => {
    if (req.method === 'POST') { req.resume(); res.on('close', () => { closed++; }); if (hold.drop) req.socket.destroy(); return; }
    const want = atLookup.length + 1; for (let i = 0; i < 50 && closed < want; i++) await new Promise(r => setTimeout(r, 10));
    atLookup.push(closed); res.writeHead(404, { 'content-type': 'application/json' }).end('{}');
  });
  await new Promise<void>(r => held.listen(0, '127.0.0.1', r));
  const task = createModule(`http://127.0.0.1:${(held.address() as AddressInfo).port}`).tasks![TEST_TASK] as SteppedTask;
  try {
    for (const reason of ['provider_timeout', 'connection_lost']) {
      await t.owner.query('DELETE FROM model_call'); hold.drop = reason === 'connection_lost'; closed = 0; atLookup.length = 0;
      const run = await finish({ modelId: await model(), sample: 'printer' }, task), all = await calls(run);
      assert.deepEqual(await outcome(run), ['completed', 'unknown', reason, 2]); assert.deepEqual(atLookup, [1, 2], 'closed before asking');
      assert.equal((await budget()).use.unknown, all[0]!.estimatedMicros * 2, 'both stay counted');
    }
  } finally { held.closeAllConnections(); held.close(); }
});

test('no login can settle another organization\'s reservation, even through a table of its own', async () => {
  for (const pool of [t.pool, t.workerPool]) await assert.rejects(withTenant(pool, HARBOR.id, async tx => {
    await tx.query('CREATE TEMP TABLE mine (tenant_id uuid, run_id uuid, step text, name text, status text) ON COMMIT DROP'); await tx.query('CREATE TRIGGER x AFTER UPDATE ON mine FOR EACH ROW EXECUTE FUNCTION settle_model_call()');
  }), /permission denied for function settle_model_call/);
  // The second lock: even the owner of the database cannot use it from another table or for another organization.
  const c = await t.owner.connect();
  try {
    for (const [table, tenant] of [['mine', NORTHLINE.id], ['outside_call', HARBOR.id]] as const) {
      await c.query('BEGIN'); await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
      if (table === 'mine') await c.query('CREATE TEMP TABLE mine (LIKE outside_call INCLUDING DEFAULTS) ON COMMIT DROP'); else await finishOne();
      if (table === 'mine') { await c.query('CREATE TRIGGER x AFTER UPDATE ON mine FOR EACH ROW EXECUTE FUNCTION settle_model_call()'); await c.query("INSERT INTO mine (tenant_id,run_id,step,name,key,request,status) VALUES ($1,gen_random_uuid(),'a','model',gen_random_uuid(),'{}','started')", [NORTHLINE.id]); }
      await assert.rejects(c.query(`UPDATE ${table} SET status='not_made' WHERE name='model'`), /settled only by its own organization/, table); await c.query('ROLLBACK');
    }
  } finally { await c.query('ROLLBACK'); c.release(); }
  async function finishOne() { await finish({ modelId: await model(), sample: 'printer' }); }
});

test('the database starts no model call without its own reservation, and startup refuses ways around the gateway', async () => {
  const modelId = await model(), version = `v${versions}`, request = { provider: 'simulated-a', model: 'sim-answers', version, text: 'Which team?', maxOutputTokens: 100, timeoutMs: 400 };
  const direct: SteppedTask = { ...real(), next: async () => ({ step: 'ask_1', call: 'model', request }) }, run = await start({ modelId, sample: 'printer' });
  await t.owner.query('UPDATE outbox SET attempts=4 WHERE run_id=$1', [run]); const stop = work(direct); try { await ended(run); } finally { await stop(); }
  assert.deepEqual([(await state(run)).status, double.requests.length], ['failed', 0]);
  // With a reservation, only what was reserved may be sent.
  const attempt = async (over: object) => { const undo = Error('undo'), at = await start({ modelId, sample: 'printer' }); await t.owner.query("UPDATE outbox SET status='done' WHERE run_id=$1", [at]); await withTenant(t.workerPool, NORTHLINE.id, async tx => {
    await tx.query("SELECT reserve_model_call($1,'ask',1,$2,$2,'internal',28,100,NULL,$3)", [at, modelId, textHash('Which team?')]);
    await tx.query("INSERT INTO outside_call (tenant_id,run_id,step,name,request) VALUES ($1,$2,'ask_1','model',$3)", [NORTHLINE.id, at, { ...request, ...over }]); throw undo;
  }).catch(e => { if (e !== undo) throw e; }); };
  await attempt({});
  for (const over of [{ text: 'Which team is it?' }, { text: 'Which tean?' }, { text: 'Which te?ma' }, { maxOutputTokens: 101 }, { maxOutputTokens: -1 }, { maxOutputTokens: 0 }, { maxOutputTokens: 1.5 }, { model: 'sim-busy' }, { version: 'other' }, { provider: 'simulated-b' }, { text: undefined }]) await assert.rejects(attempt(over), /needs its own reservation/, JSON.stringify(over));
  // A finished reservation cannot be used again.
  const done = await finish({ modelId, sample: 'printer' }); await assert.rejects(withTenant(t.workerPool, NORTHLINE.id, tx => tx.query("UPDATE outside_call SET status='started' WHERE run_id=$1", [done])), /needs its own reservation/);
  const adapter = modelCalls(double.origin).model, { onlyAs: _, ...plain } = adapter, withCalls = (calls: SteppedTask['calls']): PlatformModule[] => [module, { name: 'data', tasks: { 'data.x': { ...real(), calls } } }];
  checkModules(withCalls({ model: adapter })); checkModules(withCalls({ other: { ...plain, origins: ['http://127.0.0.1:1'] } }));
  assert.throws(() => checkModules(withCalls({ quick: adapter })), /must be named model/);
  // Another module's own adapter, a copy of the real one, or the real one for another address.
  for (const other of [{ ...plain, onlyAs: 'model', origins: ['http://127.0.0.1:1'] }, { ...adapter }, modelCalls('http://127.0.0.1:1').model]) assert.throws(() => checkModules(withCalls({ model: other })), /not the only adapter for model/);
  assert.throws(() => checkModules(withCalls({ model: { ...plain, origins: ['http://127.0.0.1:1'] } })), /name or address of the guarded call/, 'no other call may be named model');
  for (const origins of [plain.origins, plain.origins.map(o => o.replace('127.0.0.1', 'localhost')), plain.origins.map(o => o.replace('127.0.0.1', '[::1]'))]) assert.throws(() => checkModules(withCalls({ quick: { ...plain, origins } })), /name or address of the guarded call/, origins.join());
});

test('attempts cut short by our own worker do not use up a try, are limited, and a provider out of reach still leads to the fallback', async () => {
  let release!: () => void; const never = new Promise<never>((_, reject) => { release = () => reject(Error('Stopped')); }); never.catch(() => {});
  const silent = { ...real(), calls: { model: { ...real().calls.model!, send: () => never } } }, stuck: (() => Promise<void>)[] = [];
  const crash = async (run: string, n: number) => { stuck.push(work(silent)); await waitFor(`crash ${n}`, async () => (await calls(run)).length === n && (await calls(run))[n - 1]!.status === 'reserved'); await t.owner.query('UPDATE outbox SET available_at=now() WHERE run_id=$1', [run]); };
  const gone = createServer(); await new Promise<void>(r => gone.listen(0, '127.0.0.1', r)); const nowhere = `http://127.0.0.1:${(gone.address() as AddressInfo).port}`; await new Promise(r => gone.close(r));
  const fallbackId = await model({ provider: 'simulated-b', location: 'local' }), cut = 'simulated-a sim-busy: unknown interrupted', input = { modelId: await model({ name: 'sim-busy', fallbackId }), sample: 'printer' };
  try {
    let run = await start(input); await crash(run, 1); await crash(run, 2); let stop = work(); try { await ended(run); } finally { await stop(); }
    assert.deepEqual(await short(run), [cut, cut, 'simulated-a sim-busy: failed provider_busy', 'simulated-a sim-busy: failed provider_busy', 'simulated-b sim-answers: answered']);
    await t.owner.query('DELETE FROM model_call'); double.requests.length = 0;
    run = await start(input); await crash(run, 1); stop = work(createModule(nowhere).tasks![TEST_TASK] as SteppedTask); try { await ended(run); } finally { await stop(); }
    const no = 'failed provider_unreachable'; assert.deepEqual(await short(run), [cut, `simulated-a sim-busy: ${no}`, `simulated-a sim-busy: ${no}`, `simulated-b sim-answers: ${no}`, `simulated-b sim-answers: ${no}`]);
    await t.owner.query('DELETE FROM model_call');
    run = await start(input); for (let i = 1; i <= 5; i++) await crash(run, i); stop = work(); try { await ended(run); } finally { await stop(); }
    assert.deepEqual([(await state(run)).status, (await state(run)).reason, (await calls(run)).length, double.requests.length], ['failed', 'outcome_unknown', 5, 0], 'five starts, then it ends');
    // Five attempts we cut short ourselves say nothing about the provider. The five unknown rows are made to look finished as interrupted.
    await t.owner.query("UPDATE model_call SET reason='interrupted'"); assert.equal((await outcome(await finish({ modelId: await model(), sample: 'printer' })))[1], 'answered', 'the provider is not paused');
  } finally { release(); await Promise.all(stuck.map(s => s())); }
});

test('a task that reserves and never makes the call cannot finish, and leaves nothing open', async () => {
  const modelId = await model(), run = await start({ modelId, sample: 'printer' }); await t.owner.query('UPDATE outbox SET attempts=4 WHERE run_id=$1', [run]);
  const forgets: SteppedTask = { ...real(), next: async c => { await askModel(c, { name: 'ask', action: 'model.test', modelId, classification: 'internal', text: 'Which team?' }); return { receipts: [] }; } };
  const stop = work(forgets); try { await ended(run); } finally { await stop(); }
  assert.deepEqual([(await state(run)).status, (await calls(run)).length, (await budget()).use.reserved, double.requests.length], ['failed', 0, 0, 0]);
});

test('once the original model is withdrawn, its fallback is not used either', async () => {
  const fallbackId = await model({ provider: 'simulated-b', location: 'local', name: 'sim-busy' });
  for (const [after, sent] of [[2, ['simulated-a', 'simulated-a']], [3, ['simulated-a', 'simulated-a', 'simulated-b']]] as const) {
    await t.owner.query('DELETE FROM model_call'); double.requests.length = 0; const modelId = await model({ name: 'sim-busy', fallbackId, timeoutMs: 5000 });
    double.behave = (asked, io) => { void (async () => { if (double.requests.length === after) await t.call(cookies.reviewer!, 'POST', `${A}/models/${modelId}/withdraw`); normal(asked, io); })(); };
    const run = await finish({ modelId, sample: 'printer' }); assert.deepEqual(await outcome(run), ['completed', 'refused', 'model_not_approved', after]); assert.deepEqual(double.requests.map(r => r.provider), sent);
  }
});

test('a retry sends the text the request started with, checked against its label then and now', async () => {
  const fallbackId = await model({ provider: 'simulated-b', location: 'local', maxClassification: 'public' }), modelId = await model({ name: 'sim-busy', fallbackId }), input = { modelId, sample: 'printer' };
  const changing = (labels: string[], seen: ModelResult[]) => { let n = 0; const next = (c: Parameters<SteppedTask['next']>[0]) => { const i = n++; return asking({ modelId, text: `Text ${i}`, classification: labels[Math.min(i, labels.length - 1)]! }, seen).next(c); }; return { ...real(), next }; };
  const cases = [[['public'], ['simulated-a', 'simulated-a', 'simulated-b'], null], [['internal', 'public'], ['simulated-a', 'simulated-a'], 'classification_exceeds_grant'], [['public', 'restricted'], ['simulated-a'], 'classification_exceeds_grant']] as const;
  for (const [labels, sent, reason] of cases) {
    await t.owner.query('DELETE FROM model_call'); double.requests.length = 0; const seen: ModelResult[] = []; await finish(input, changing([...labels], seen));
    assert.deepEqual(double.requests.map(r => [r.provider, r.text]), sent.map(p => [p, 'Text 0']), labels.join()); assert.equal(seen[0]!.reason, reason, labels.join());
  }
});

test('the simulated provider keeps no texts in normal runs, refuses a huge body, and forgets old requests', async () => {
  const plain = await startDouble(), post = (key: string, text: string) => fetch(`${plain.origin}/simulated-a/generate`, { method: 'POST', headers: { 'idempotency-key': key }, body: JSON.stringify({ model: 'sim-answers', text, maxOutputTokens: 5 }) }), ask = async (key: string) => (await fetch(`${plain.origin}/simulated-a/requests/${key}`)).status;
  try {
    assert.equal((await post('big', 'x'.repeat(4_000_001))).status, 413); assert.equal(await ask('big'), 404);
    await (await post('first', 'x')).json(); assert.equal(await ask('first'), 200); for (let i = 0; i < 1000; i++) await (await post(`k${i}`, 'x')).json();
    assert.deepEqual([await ask('first'), await ask('k999'), plain.requests.length], [404, 200, 0]);
  } finally { await plain.close(); }
});

test('last month\'s use does not count, and one organization\'s failures do not pause another', async () => {
  const modelId = await model(), input = { modelId, sample: 'printer' }, cost = (Buffer.byteLength(SAMPLES.printer.text) + 16) * 3 + 100 * 15;
  await setBudget(cost); await finish(input); assert.equal((await outcome(await finish(input)))[2], 'budget_exhausted');
  const move = (to: string) => t.owner.query(`UPDATE model_call SET created_at = date_trunc('month', clock_timestamp(), 'UTC') ${to} WHERE status='answered'`);
  await move(''); assert.equal((await outcome(await finish(input)))[2], 'budget_exhausted', 'the first moment of the month counts');
  await move("- interval '1 second'"); assert.equal((await outcome(await finish(input)))[1], 'answered', 'the moment before does not');
  await t.owner.query('DELETE FROM model_call');
  await setBudget(100 * DOLLAR); const busy = await model({ name: 'sim-busy' }); for (let i = 0; i < 3; i++) await finish({ modelId: busy, sample: 'printer' });
  assert.equal((await outcome(await finish(input)))[2], 'provider_paused');
  const as = async (role: string) => t.as(role, HARBOR), [operator, reviewer, sponsor] = [await as('operator'), await as('reviewer'), await as('sponsor')];
  const theirs = (await t.call(operator, 'POST', `${A}/models`, { ...MODEL, version: 'pause' })).body.id; await t.call(reviewer, 'POST', `${A}/models/${theirs}/approve`);
  await t.call(sponsor, 'POST', `${A}/budget`, { monthlyMicros: 100 * DOLLAR, requestsPerMinute: 100, expectedVersion: 0 });
  const plan = (await t.call(sponsor, 'POST', '/initiatives', { title: 'Try it here', problem: 'Another organization uses the same provider.' })).body.id; await t.call(reviewer, 'POST', `/initiatives/${plan}/approve`);
  const run = (await t.call(operator, 'POST', '/runs', { initiativeId: plan, task: TEST_TASK, input: { modelId: theirs, sample: 'printer' } })).body.id, stop = work(); try { await ended(run); } finally { await stop(); }
  assert.equal((await outcome(run))[1], 'answered');
});

test('a case is read only with permission to read cases, and the database itself guards reservations', async () => {
  const caseId = (await t.owner.query("SELECT id FROM service_case WHERE classification='internal' AND tenant_id=$1 LIMIT 1", [NORTHLINE.id])).rows[0].id, modelId = await model();
  const { rows: [{ rules }] } = await t.owner.query('SELECT rules FROM policy_version WHERE active AND tenant_id=$1', [NORTHLINE.id]), use = (r: object) => t.owner.query('UPDATE policy_version SET rules=$2 WHERE active AND tenant_id=$1', [NORTHLINE.id, r]);
  try {
    await use({ ...rules, allow: { ...rules.allow, 'data.read': ['admin'] } }); const run = await finish({ modelId, caseId });
    assert.deepEqual([(await state(run)).status, (await state(run)).reason, double.requests.length, (await calls(run)).length], ['failed', 'role_not_permitted', 0, 0]);
  } finally { await use(rules); }
  assert.equal((await outcome(await finish({ modelId, caseId })))[1], 'answered', 'with the permission it works');
  await assert.rejects(withTenant(t.pool, NORTHLINE.id, tx => tx.query("SELECT reserve_model_call(gen_random_uuid(),'x',1,NULL,NULL,'public',1,1,NULL,NULL)")), /permission denied for function reserve_model_call/);
  const proposed = (await t.call(cookies.operator!, 'POST', `${A}/models`, { ...MODEL, version: 'not approved' })).body.id, run = await start({ modelId, sample: 'printer' }); await t.owner.query("UPDATE outbox SET status='done' WHERE run_id=$1", [run]);
  assert.deepEqual([await reserve(run, proposed), await reserve(run, modelId)], ['model_not_approved', 'permitted']);
});

test('only an answer known to mean "not done" releases the money', async () => {
  const modelId = await model(), estimate = (Buffer.byteLength(SAMPLES.printer.text) + 16) * 3 + 100 * 15;
  for (const [status, want, counted] of [[408, 'unknown provider_error', 2], [409, 'unknown provider_error', 2], [425, 'unknown provider_error', 2], [499, 'unknown provider_error', 2], [503, 'unknown provider_error', 2], [500, 'unknown provider_error', 2], [418, 'unknown provider_error', 2], [400, 'declined provider_refused', 0], [422, 'declined provider_refused', 0], [429, 'failed provider_busy', 0]] as const) {
    // Answered here and saved at the provider, then answered here by something in between while the provider is still working.
    for (const between of [false, true]) {
      await t.owner.query('DELETE FROM model_call'); double.behave = (_asked, io) => between ? io.pass(status, {}) : io.reply(status, {});
      const run = await finish({ modelId, sample: 'printer' }), all = await calls(run); assert.ok(all.every(c => `${c.status} ${c.reason}` === want), `${status}: ${await short(run)}`); assert.equal((await budget()).use.unknown, estimate * counted, `${status}`);
    }
  }
});

test('a worker told to stop saves the call it is making, starts nothing more, and leaves the run for the next one without using up an attempt', async () => {
  let go!: () => void; double.behave = (_asked, io) => { go = () => io.reply(429, {}); };
  const run = await start({ modelId: await model({ timeoutMs: 10_000 }), sample: 'printer' }), stop = work(); await waitFor('the request', async () => double.requests.length === 1);
  const stopped = stop(); go(); await stopped;
  const job = async () => (await t.owner.query('SELECT status, attempts, available_at <= now() AS due FROM outbox WHERE run_id=$1', [run])).rows[0];
  assert.deepEqual([await short(run), (await state(run)).status, await job(), double.requests.length], [['simulated-a sim-answers: failed provider_busy'], 'running', { status: 'pending', attempts: 0, due: true }, 1]);
  double.behave = normal; const next = work(); try { await ended(run); } finally { await next(); }
  assert.deepEqual([(await outcome(run))[1], double.requests.length, (await job()).attempts], ['answered', 2, 1]);
});

test('the clean-ups in migrations 017 and 024 close reservations that were never sent, and only those', async () => {
  const modelId = await model(), run = await start({ modelId, sample: 'printer' }), read = (f: string) => readFileSync(new URL(`../../packages/persistence/migrations/${f}`, import.meta.url), 'utf8'), c = await t.owner.connect();
  await t.owner.query("UPDATE outbox SET status='done' WHERE run_id=$1", [run]);
  const cleanUp = (sql: string) => { const at = sql.search(/^UPDATE model_call c SET status = /m); assert.ok(at > 0, 'found'); return sql.slice(at, sql.indexOf(';', at)); };
  const rows = async () => (await c.query("SELECT request || ' ' || status || ' ' || counted_micros AS r FROM model_call ORDER BY request")).rows.map(r => r.r);
  try {
    await c.query('BEGIN'); await c.query('ALTER TABLE model_call DISABLE TRIGGER reservation_has_call; ALTER TABLE outside_call DISABLE TRIGGER model_call_reserved');
    for (const [name, call] of [['alone', null], ['other', 'letters'], ['sent', 'model']] as const) {
      await c.query("INSERT INTO model_call (tenant_id,run_id,request,attempt,model_id,classification,status,estimated_micros) VALUES ($1,$2,$3,1,$4,'public','reserved',5)", [NORTHLINE.id, run, name, modelId]);
      if (call) await c.query("INSERT INTO outside_call (tenant_id,run_id,step,name,request) VALUES ($1,$2,$3,$4,'{}')", [NORTHLINE.id, run, `${name}_1`, call]);
    }
    await c.query(cleanUp(read('017_model_call_reservations.sql'))); assert.deepEqual(await rows(), ['alone failed 0', 'other reserved 5', 'sent reserved 5']);
    await c.query(cleanUp(read('024_close_unsent_reservations.sql'))); assert.deepEqual(await rows(), ['alone failed 0', 'other failed 0', 'sent reserved 5']);
  } finally { await c.query('ROLLBACK'); c.release(); }
});

test('the fingerprint of a text is kept only while its call is open', async () => {
  let go!: () => void; double.behave = (asked, io) => { go = () => io.reply(200, answerTo(asked)); };
  const run = await start({ modelId: await model({ timeoutMs: 10_000 }), sample: 'printer' }), stop = work(), hashes = async () => (await t.owner.query('SELECT text_hash FROM model_call')).rows.map(r => r.text_hash);
  try { await waitFor('the request', async () => double.requests.length === 1); assert.deepEqual(await hashes(), [textHash(SAMPLES.printer.text)]); go(); await ended(run); } finally { go(); await stop(); }
  await finish({ modelId: await model({ maxClassification: 'public' }), sample: 'printer' }); assert.deepEqual(await hashes(), [null, null], 'answered, and refused');
});
