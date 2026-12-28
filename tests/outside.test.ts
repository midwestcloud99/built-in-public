// Calls outside the database, against a real local server that can fail in every way that matters.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { after, before, beforeEach } from 'node:test';
import { z } from 'zod';
import { runWorker } from '../apps/worker/worker.ts';
import { NORTHLINE } from '../fixtures/seed.ts';
import { CallNotMade, CallRefused, checkModules, collectTasks, PermanentError, type CallIo, type OutsideCall, type PlatformModule, type SteppedTask, type Task } from '../packages/module-kit/index.ts';
import { MAX_CALL_MS, STOP_MS } from '../packages/module-kit/limits.ts';
import { callIo, callProblem } from '../packages/module-kit/outside.ts';
import { withTenant } from '../packages/persistence/index.ts';
import { waitFor } from '../scripts/local.ts';
import { openTestApi } from './support.ts';

let t: Awaited<ReturnType<typeof openTestApi>>, idea: string, origin: string;
type Hit = { url: string; key: string; body: unknown };
let hits: Hit[] = [], effects = new Set<string>(), answer: (hit: Hit, res: ServerResponse, req: IncomingMessage) => void;
const json = (res: ServerResponse, body: unknown, status = 200) => res.headersSent || res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
/** The other side does its work, then answers. */
const act = (hit: Hit, res: ServerResponse) => { effects.add(hit.key); json(res, { number: 7 }); };
const server = createServer(async (req, res) => {
  let body = ''; for await (const part of req) body += part;
  const hit = { url: req.url!, key: String(req.headers['idempotency-key']), body: body ? JSON.parse(body) : null }; hits.push(hit);
  if (hit.url === '/handled') return json(res, { number: effects.has(hit.key) ? 7 : null });
  answer(hit, res, req);
});
const send = async (request: unknown, io: CallIo, url = `${origin}/act`) => {
  const r = await io.fetch(url, { method: 'POST', body: JSON.stringify(request) });
  if (r.status === 429) throw new CallNotMade('Too busy'); if (r.status === 400) throw new CallRefused('Not acceptable');
  return r.json();
};
const call = (over: Partial<OutsideCall> = {}): OutsideCall => ({ origins: [origin], timeoutMs: 1500, repeat: 'safe', result: z.object({ number: z.number() }), send, ...over });
/** One call, then a second that uses the first one's result, then a receipt. */
const twoSteps = (over: Partial<OutsideCall> = {}, request = () => ({ ask: 'first' })): SteppedTask => ({
  action: 'run.start', input: z.strictObject({}), calls: { act: call(over) },
  next: async ({ results: { first, second } }) => !first ? { step: 'first', call: 'act', request: request() } : !second ? { step: 'second', call: 'act', request: { got: first.number } } : { receipts: [{ kind: 'total', result: { sum: Number(first.number) + Number(second.number) } }] },
});
const moduleWith = (task: Task): PlatformModule => ({ name: 'data', tasks: { 'data.calls': task } });
/** Queues a run directly: which tasks exist differs per test, and the API is fixed at startup. */
async function queue() {
  const run = (await t.call(await t.as('operator'), 'POST', '/runs', { initiativeId: idea })).body.id as string;
  await t.owner.query("UPDATE run SET task='data.calls' WHERE id=$1", [run]);
  return run;
}
const work = (task: Task) => { const stop = new AbortController(), done = runWorker(t.workerPool, collectTasks([moduleWith(task)]), { signal: stop.signal, leaseMs: 60_000 }); return async () => { stop.abort(); await done; }; };
const state = async (run: string) => (await t.owner.query('SELECT status, reason_code AS reason, (SELECT count(*)::int FROM effect_receipt WHERE run_id=r.id) AS receipts, (SELECT attempts FROM outbox WHERE run_id=r.id) AS attempts FROM run r WHERE id=$1', [run])).rows[0];
const calls = async (run: string) => (await t.owner.query("SELECT step || ' ' || status AS c FROM outside_call WHERE run_id=$1 ORDER BY started_at", [run])).rows.map(r => r.c);
const ended = (run: string) => waitFor('the run to end', async () => !['queued', 'running'].includes((await state(run)).status));
async function finishes(task: Task) { const run = await queue(), stop = work(task); try { await ended(run); return run; } finally { await stop(); } }

before(async () => {
  t = await openTestApi(); await new Promise<void>(r => server.listen(0, '127.0.0.1', r)); origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  idea = (await t.call(await t.as('sponsor'), 'POST', '/initiatives', { title: 'Outside work', problem: 'Some work happens elsewhere.' })).body.id;
  await t.call(await t.as('reviewer'), 'POST', `/initiatives/${idea}/approve`);
});
// A job an earlier test left waiting would be claimed by the next test's worker.
beforeEach(async () => { await t.owner.query("UPDATE outbox SET status='dead' WHERE status='pending'"); hits = []; effects = new Set(); answer = act; });
after(async () => { server.closeAllConnections(); server.close(); await t?.close(); });

test('steps run in order, each uses the saved result before it, and the receipt is saved once', async () => {
  const run = await finishes(twoSteps());
  assert.deepEqual(await state(run), { status: 'completed', reason: null, receipts: 1, attempts: 1 });
  assert.deepEqual(hits.map(h => h.body), [{ ask: 'first' }, { got: 7 }]); assert.notEqual(hits[0]!.key, hits[1]!.key);
  const types = (await t.owner.query("SELECT envelope->>'type' AS t FROM event WHERE run_id=$1 ORDER BY seq", [run])).rows.map(r => r.t);
  assert.deepEqual(types, ['run.queued', 'run.started', 'call.started', 'call.succeeded', 'call.started', 'call.succeeded', 'effect.committed', 'run.completed']);
});

test('a stop does not wait for a call, and nothing follows the call', async () => {
  let let_go!: () => void; const held = new Promise<void>(r => { let_go = r; }); answer = (hit, res) => void held.then(() => act(hit, res));
  const run = await queue(), stop = work(twoSteps({ timeoutMs: 10_000 })), admin = await t.as('admin');
  try {
    await waitFor('the call', async () => hits.length === 1);
    const start = Date.now(); assert.equal((await t.call(admin, 'POST', '/modules/governance/stop', { reason: 'During a call' })).status, 200);
    assert.ok(Date.now() - start < 1000, `the stop took ${Date.now() - start} ms`);
    let_go(); await ended(run);
    assert.deepEqual(await state(run), { status: 'cancelled', reason: 'platform_stopped', receipts: 0, attempts: 1 });
    assert.deepEqual(await calls(run), ['first succeeded'], 'what happened is on record'); assert.equal(hits.length, 1);
  } finally { let_go(); await stop(); await t.call(await t.as('reviewer'), 'POST', '/modules/governance/resume'); }
});

test('a worker that lost its job cannot save, and the call keeps its key', async () => {
  const gates: (() => void)[] = []; answer = (hit, res) => { effects.add(hit.key); gates.push(() => json(res, { number: gates.length === 1 ? 1 : 7 })); };
  const run = await queue(), task = twoSteps({ timeoutMs: 20_000 }), first = work(task);
  let second = async () => {};
  try {
    await waitFor('the first call', async () => hits.length === 1);
    await t.owner.query('UPDATE outbox SET available_at=now() WHERE run_id=$1', [run]); // As if the lease had run out.
    second = work(task); await waitFor('the second worker', async () => hits.length === 2);
    assert.equal(hits[0]!.key, hits[1]!.key); assert.equal(effects.size, 1);
    gates[0]!(); await new Promise(r => setTimeout(r, 500));
    assert.deepEqual(await calls(run), ['first started'], 'the late answer was not saved');
    answer = act; gates[1]!(); await ended(run);
    assert.deepEqual(await state(run), { status: 'completed', reason: null, receipts: 1, attempts: 2 });
    assert.equal((await t.owner.query("SELECT count(*)::int AS n FROM event WHERE run_id=$1 AND envelope->>'type'='call.succeeded'", [run])).rows[0].n, 2);
  } finally { gates.forEach(g => g()); await first(); await second(); }
});

test('after an unknown outcome: check asks first, safe repeats the same request, never stops', async () => {
  const loseAnswer = () => { let lost = false; answer = (hit, res, req) => { if (lost) return act(hit, res); lost = true; effects.add(hit.key); req.socket.destroy(); }; };
  const check: OutsideCall['check'] = async (_r, io) => { const { number } = await (await io.fetch(`${origin}/handled`)).json(); return number === null ? null : { number }; };
  loseAnswer(); let run = await finishes(twoSteps({ repeat: 'check', check }));
  assert.equal((await state(run)).status, 'completed'); assert.deepEqual(hits.map(h => h.url), ['/act', '/handled', '/act'], 'the first step was not sent again');

  hits = []; loseAnswer(); let n = 0; run = await finishes(twoSteps({ repeat: 'safe' }, () => ({ ask: `version ${++n}` })));
  assert.equal((await state(run)).status, 'completed'); assert.deepEqual([hits[0]!.key, hits[0]!.body], [hits[1]!.key, hits[1]!.body]);

  hits = []; loseAnswer(); run = await finishes(twoSteps({ repeat: 'never' }));
  assert.deepEqual(await state(run), { status: 'failed', reason: 'outcome_unknown', receipts: 0, attempts: 2 });
  assert.equal(hits.length, 1); assert.deepEqual(await calls(run), ['first unknown']);
});

test('if the check itself fails, the outcome stays unknown and nothing is sent again', async () => {
  answer = (hit, _res, req) => { effects.add(hit.key); req.socket.destroy(); };
  const run = await queue(), stop = work(twoSteps({ repeat: 'check', check: async () => { throw new CallRefused('Not telling'); } }));
  try {
    await waitFor('a failed check', async () => String((await t.owner.query('SELECT last_error FROM outbox WHERE run_id=$1', [run])).rows[0].last_error).startsWith('Could not find out')); assert.doesNotMatch(String((await t.owner.query('SELECT last_error FROM outbox WHERE run_id=$1', [run])).rows[0].last_error), /Not telling/);
    assert.equal(hits.length, 1); assert.deepEqual(await calls(run), ['first started']);
    await t.owner.query("UPDATE membership SET status='suspended' WHERE user_id=$1", [NORTHLINE.users.find(u => u.role === 'operator')!.id]);
    await t.owner.query('UPDATE outbox SET available_at=now() WHERE run_id=$1', [run]); await ended(run);
    assert.deepEqual([(await state(run)).reason, await calls(run)], ['access_revoked', ['first unknown']], 'a cancelled run still says so');
  } finally { await stop(); await t.owner.query("UPDATE membership SET status='active' WHERE user_id=$1", [NORTHLINE.users.find(u => u.role === 'operator')!.id]); }
});

test('a refusal ends the run at once, and "too busy" is tried again', async () => {
  answer = (_h, res) => json(res, {}, 400); let run = await finishes(twoSteps({ repeat: 'never' }));
  assert.deepEqual([await state(run), await calls(run), hits.length], [{ status: 'failed', reason: 'call_refused', receipts: 0, attempts: 1 }, ['first refused'], 1]);
  hits = []; let busy = true; answer = (hit, res) => { if (!busy) return act(hit, res); busy = false; json(res, {}, 429); };
  let n = 0; run = await finishes(twoSteps({ repeat: 'never' }, () => ({ ask: `version ${++n}` })));
  assert.deepEqual([(await state(run)).status, hits.length], ['completed', 3], 'certainly not made, so even "never" may retry');
  assert.equal(n, 2); assert.deepEqual([hits[0]!.key, hits[0]!.body], [hits[1]!.key, hits[1]!.body], 'the saved request is sent, not a newer one');
});

test('a call that ignores its time limit is abandoned, and an unusable answer is not saved', async () => {
  const start = Date.now(); let run = await finishes(twoSteps({ timeoutMs: 300, repeat: 'never', send: () => new Promise(() => {}) }));
  assert.equal((await state(run)).reason, 'outcome_unknown'); assert.ok(Date.now() - start < 8000);
  for (const wrong of [{ number: 'seven' }, { number: 7, extra: 'x'.repeat(300_000) }]) {
    answer = (_h, res) => json(res, wrong); run = await finishes(twoSteps({ result: z.looseObject({ number: z.number() }) }));
    assert.deepEqual(await state(run), { status: 'failed', reason: 'result_invalid', receipts: 0, attempts: 1 }); assert.deepEqual(await calls(run), ['first succeeded']);
  }
});

test('calls reach only the places they declare, and only this machine', async () => {
  const elsewhere = 'http://localhost:1/x';
  let run = await finishes(twoSteps({ send: (r, io) => send(r, io, elsewhere) }));
  assert.deepEqual([(await state(run)).reason, hits.length], ['destination_not_allowed', 0]);
  answer = (_h, res) => res.writeHead(302, { location: elsewhere }).end();
  run = await finishes(twoSteps({ repeat: 'never' })); assert.equal((await state(run)).status, 'failed');
  const bad: [Partial<OutsideCall>, RegExp][] = [[{ origins: ['https://example.com'] }, /only reach this machine/], [{ origins: ['http://127.0.0.1.example.com'] }, /only reach this machine/], [{ origins: [`${origin}/path`] }, /not exact/], [{ timeoutMs: 60_001 }, /time limit/], [{ repeat: 'check' }, /needs check/]];
  for (const [over, message] of bad) assert.throws(() => checkModules([moduleWith(twoSteps(over))]), message);
  checkModules([moduleWith(twoSteps())]);
});

/** The first answer is lost after the other side did its work. */
const loseFirst = () => { let lost = false; answer = (hit, res, req) => { if (lost) return act(hit, res); lost = true; effects.add(hit.key); req.socket.destroy(); }; };
const handled: OutsideCall['check'] = async (_r, io) => { const { number } = await (await io.fetch(`${origin}/handled`)).json(); return number === null ? null : { number }; };

test('an unknown call is settled before the task decides anything else', async () => {
  for (const [repeat, status] of [['never', 'failed'], ['check', 'completed']] as const) {
    hits = []; loseFirst(); let n = 0;
    const run = await finishes({ ...twoSteps({ repeat, check: handled }), next: async () => n++ ? { receipts: [{ kind: 'total', result: { sum: 0 } }] } : { step: 'first', call: 'act', request: {} } });
    assert.deepEqual([(await state(run)).status, await calls(run)], [status, [repeat === 'never' ? 'first unknown' : 'first succeeded']]);
  }
});

test('once a request has left, only the call\'s own word counts as proof that nothing happened', async () => {
  // A real port that nothing listens on any more. fetch blocks low ports such as 1 before it connects.
  const closed = createServer(); await new Promise<void>(r => closed.listen(0, '127.0.0.1', r));
  const dead = `http://127.0.0.1:${(closed.address() as AddressInfo).port}`; await new Promise(r => closed.close(r));
  const post = (io: CallIo, to = origin) => io.fetch(`${to}/act`, { method: 'POST', body: '{}' });
  const wrong: OutsideCall['send'][] = [
    async (_r, io) => { await post(io); throw new PermanentError('bad_answer'); }, async (_r, io) => { await post(io); return post(io, 'http://localhost:1'); },
    async (_r, io) => { await post(io).catch(() => {}); return post(io, dead); }, async (_r, io) => (await Promise.all([post(io), post(io, dead)]))[0],
  ];
  for (const [i, send] of wrong.entries()) {
    hits = []; if (i === 2) loseFirst(); else answer = act;
    const run = await finishes(twoSteps({ repeat: 'never', origins: [origin, dead], send }));
    assert.deepEqual([(await state(run)).reason, await calls(run)], ['outcome_unknown', ['first unknown']], `case ${i}`);
    // In the last case the other request may be cancelled on its way.
    assert.ok(i === 3 ? hits.length <= 1 : hits.length === 1, `case ${i} was sent ${hits.length} times`);
  }
  let run = await finishes(twoSteps({ send: async () => { throw new PermanentError('case_missing'); } }));
  assert.deepEqual([(await state(run)).reason, await calls(run)], ['case_missing', ['first not_made']]);
  let n = 0; hits = []; answer = act; run = await finishes(twoSteps({ repeat: 'never', origins: [origin, dead], send: async (r, io) => n++ ? send(r, io) : post(io, dead) }));
  assert.deepEqual([(await state(run)).status, hits.length], ['completed', 2], 'nothing had left, so trying again is safe');
});

test('how a call ended and the end of the run are saved together', async () => {
  const cases: [Partial<OutsideCall>, string, string][] = [[{ send: async () => ({ number: 'seven' }) }, 'result_invalid', 'first succeeded'], [{ send: async () => { throw new CallRefused(); } }, 'call_refused', 'first refused']];
  for (const [over, reason, step] of cases) {
    // The database is lost right after the first commit that follows the call.
    let called = false, down = false; const task = twoSteps({ ...over, repeat: 'never', send: async (r, io) => { called = true; return over.send!(r, io); } });
    const pool = new Proxy(t.workerPool, { get(p, k) {
      if (k === 'query') return async (...a: unknown[]) => { if (down) throw Error('down'); return (p.query as Function)(...a); };
      if (k !== 'connect') return Reflect.get(p, k);
      return async () => { if (down) throw Error('down'); const c = await p.connect(), query = c.query; c.query = (async (...a: unknown[]) => { const r = await (query as Function).apply(c, a); if (called && a[0] === 'COMMIT') down = true; return r; }) as never;
        const release = c.release; c.release = ((e?: Error) => { c.query = query; c.release = release; release.call(c, e); }) as never; return c; };
    } });
    const run = await queue(), stop = new AbortController(), done = runWorker(pool, collectTasks([moduleWith(task)]), { signal: stop.signal, leaseMs: 60_000 });
    try { await waitFor('the lost database', async () => down); } finally { stop.abort(); await done; }
    assert.deepEqual([await state(run), await calls(run)], [{ status: 'failed', reason, receipts: 0, attempts: 1 }, [step]]);
  }
});

test('a stop saved while asking what happened prevents the call from being sent again', async () => {
  let let_go!: () => void, asking = false; const held = new Promise<void>(r => { let_go = r; }); answer = (_hit, _res, req) => req.socket.destroy();
  const run = await queue(), stop = work(twoSteps({ repeat: 'check', timeoutMs: 10_000, check: async () => { asking = true; await held; return null; } })), admin = await t.as('admin');
  try {
    await waitFor('the question', async () => asking); assert.equal((await t.call(admin, 'POST', '/modules/governance/stop', { reason: 'While asking' })).status, 200);
    let_go(); await ended(run); assert.deepEqual([(await state(run)).reason, await calls(run), hits.length], ['platform_stopped', ['first not_made'], 1]);
  } finally { let_go(); await stop(); await t.call(await t.as('reviewer'), 'POST', '/modules/governance/resume'); }
});

test('a slow decision does not use up the time held for the call', async () => {
  const run = await queue(), task = twoSteps(), next = task.next; let n = 0, left = 0;
  const stop = work({ ...task, next: async c => { if (!n++) await new Promise(r => setTimeout(r, 3000)); return next(c); }, calls: { act: call({ send: async (r, io) => { left ||= (await t.owner.query('SELECT extract(epoch FROM available_at - now())::float AS s FROM outbox WHERE run_id=$1', [run])).rows[0].s; return send(r, io); } }) } });
  try { await ended(run); } finally { await stop(); }
  assert.ok(left > 10 && left <= 11.5, `held for ${left} seconds more, of 11.5`);
});

test('an answer the database cannot keep ends the run, and check must say null to mean no', async () => {
  for (const text of ['a\u0000b', 'half \ud83d']) {
    hits = []; answer = (_h, res) => json(res, { number: 7, text }); const run = await finishes(twoSteps({ result: z.looseObject({ number: z.number() }) }));
    assert.deepEqual([(await state(run)).reason, hits.length], ['result_invalid', 1]);
  }
  answer = (_h, res) => json(res, { number: 7, text: 'C:\\u0000 and \ud83d\ude00' }); assert.equal((await state(await finishes(twoSteps({ result: z.looseObject({ number: z.number() }) })))).status, 'completed', 'ordinary text that looks similar is fine');
  hits = []; loseFirst(); const run = await queue(), stop = work(twoSteps({ repeat: 'check', check: async () => undefined }));
  try { await waitFor('a failed check', async () => /returned nothing/.test((await t.owner.query('SELECT last_error FROM outbox WHERE run_id=$1', [run])).rows[0].last_error)); } finally { await stop(); }
  assert.deepEqual([hits.length, await calls(run)], [1, ['first started']]);
});

test('what the other side sent never reaches the worker log or the job', async () => {
  const lines: string[] = [], write = process.stdout.write; answer = (_h, res) => { res.writeHead(200).end('PRIVATE-TEXT in a broken answer'); };
  const run = await queue(); process.stdout.write = ((x: string | Uint8Array) => { lines.push(String(x)); return true; }) as typeof write;
  try {
    const stop = work(twoSteps({ repeat: 'never' })); try { await ended(run); } finally { await stop(); }
    const said = work(twoSteps({ send: async () => { throw new PermanentError('PRIVATE-TEXT'); } })), other = await queue(); try { await ended(other); } finally { await said(); }
    assert.equal((await state(other)).reason, 'task_faulty');
  } finally { process.stdout.write = write; }
  assert.match(lines.join(''), /job failed.*SyntaxError/); assert.doesNotMatch(lines.join(''), /PRIVATE/);
  assert.equal((await t.owner.query("SELECT 1 FROM outbox WHERE last_error LIKE '%PRIVATE%'")).rowCount, 0); assert.equal((await t.owner.query("SELECT 1 FROM event WHERE envelope::text LIKE '%PRIVATE%'")).rowCount, 0);
});

test('any task can fail for good at once, and a job put back gets a new claim number', async () => {
  const run = await finishes({ action: 'run.start', input: z.strictObject({}), execute: async () => { throw new PermanentError('case_missing'); } });
  assert.deepEqual(await state(run), { status: 'failed', reason: 'case_missing', receipts: 0, attempts: 1 });
  const other = await queue(), holder = await t.owner.connect(); let stop = async () => {};
  try {
    await holder.query('BEGIN'); await holder.query("SELECT set_config('app.tenant_id',$1,true)", [NORTHLINE.id]); await holder.query('SELECT lock_organization(true)');
    stop = work(twoSteps());
    const claims = async () => (await t.owner.query('SELECT claim, attempts FROM outbox WHERE run_id=$1', [other])).rows[0];
    await waitFor('the job to be put back', async () => { const c = await claims(); return c.claim >= 1 && c.attempts === 0; });
    await holder.query('COMMIT'); await ended(other);
    const { claim, attempts } = await claims(); assert.ok(claim >= 2, 'a new number'); assert.deepEqual([attempts, (await state(other)).status], [1, 'completed']);
  } finally { await holder.query('ROLLBACK').catch(() => {}); holder.release(); await stop(); }
});

test('a task that throws nothing at all fails its run and leaves the worker running', async () => {
  const run = await queue(), stop = work({ action: 'run.start', input: z.strictObject({}), execute: async () => { throw undefined; } });
  try {
    await waitFor('the failure on record', async () => /not an error/.test((await t.owner.query('SELECT last_error FROM outbox WHERE run_id=$1', [run])).rows[0].last_error));
    await t.owner.query('UPDATE outbox SET attempts=4, available_at=now() WHERE run_id=$1', [run]); await ended(run);
    assert.equal((await state(run)).reason, 'attempts_exhausted');
  } finally { await stop(); }
});

test('the record of calls is limited to one organization, and the account of the API cannot read or write it', async () => {
  const run = await finishes(twoSteps());
  for (const sql of ['SELECT 1 FROM outside_call', 'SELECT request, result FROM outside_call', 'SELECT count(*) FROM outside_call', "UPDATE outside_call SET result='{}'", "INSERT INTO outside_call (step) VALUES ('x')", 'DELETE FROM outside_call']) await assert.rejects(withTenant(t.pool, NORTHLINE.id, tx => tx.query(sql)), /permission denied for table outside_call/, sql);
  assert.equal((await t.workerPool.query('SELECT 1 FROM outside_call')).rowCount, 0, 'nothing without an organization');
  assert.equal(await withTenant(t.workerPool, '00000000-0000-4000-8000-000000000002', async tx => (await tx.query('SELECT 1 FROM outside_call')).rowCount), 0);
  assert.equal(await withTenant(t.workerPool, NORTHLINE.id, async tx => (await tx.query('SELECT 1 FROM outside_call WHERE run_id=$1', [run])).rowCount), 2);
  await assert.rejects(withTenant(t.workerPool, NORTHLINE.id, tx => tx.query("UPDATE outside_call SET request='{}'")), /permission denied/);
  await assert.rejects(withTenant(t.workerPool, NORTHLINE.id, tx => tx.query('UPDATE outbox SET claim=0')), /permission denied/);
});

test('a call can end one of its requests early, and can never extend the time limit', { timeout: 5000 }, async () => {
  answer = () => {}; const cut = new AbortController(), all = new AbortController(), io = callIo(call(), 'k', all.signal);
  const early = io.fetch(`${origin}/act`, { signal: cut.signal }); cut.abort(); await assert.rejects(early, { name: 'AbortError' }); assert.equal(all.signal.aborted, false);
  const long = io.fetch(`${origin}/act`, { signal: new AbortController().signal }); all.abort(); await assert.rejects(long, { name: 'AbortError' });
});

test('a stop waits longer for the worker than any allowed call can take', () => {
  const call = (timeoutMs: number) => callProblem({ origins: ['http://127.0.0.1:1'], timeoutMs, repeat: 'safe', result: z.object({}), send: async () => ({}) });
  assert.equal(call(MAX_CALL_MS), null); assert.match(call(MAX_CALL_MS + 1)!, /time limit/); assert.ok(STOP_MS >= MAX_CALL_MS + 10_000, 'and it has time to save how the call ended');
  // Both places that wait for a worker use that number. A real call this long would make the test take a minute.
  const file = (name: string) => readFileSync(new URL(`../scripts/${name}`, import.meta.url), 'utf8'); assert.match(file('stack.ts'), /stopProcess\(c, 'SIGTERM', STOP_MS\)/); assert.match(file('start.ts'), /const end = performance\.now\(\) \+ STOP_MS/);
});
