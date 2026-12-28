// End to end against a fresh PostgreSQL server and separate API and worker processes. Nothing is mocked.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import type { ChildProcess } from 'node:child_process';
import pg from 'pg';
import { openStack, stopProcess, waitFor } from '../scripts/local.ts';
import { EXPECTED_CASES, HARBOR, NORTHLINE, POLICY, seed, TENANTS } from '../fixtures/seed.ts';
import { createServer as createApi } from '../apps/api/server.ts';
import { runWorker } from '../apps/worker/worker.ts';
import { checkModules, collectTasks } from '../packages/module-kit/index.ts';
import { createPool, migrate, withTenant } from '../packages/persistence/index.ts';
import { exampleModule } from './example-module.ts';
import type { DecisionT, EventT, InitiativeT, Page, RunT } from '../packages/contracts/index.ts';

const freePort = () => new Promise<number>(r => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => r(port)); }); });
const dir = mkdtempSync(join(tmpdir(), 'platform-test-'));
let stack: Awaited<ReturnType<typeof openStack>>, api: ChildProcess, worker: ChildProcess, owner: pg.Pool;
let keys = 0;

type Reply<T> = { status: number; body: T & { error: { code: string; reason: string; correlationId: string; runId?: string } }; headers: Headers };
class Client {
  cookie = '';
  async call<T = Record<string, never>>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply<T>> {
    const res = await fetch(stack.base + '/api/v1' + path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(this.cookie ? { cookie: this.cookie } : {}),
      ...(method === 'POST' ? { 'idempotency-key': `test-key-${++keys}` } : {}), ...headers } });
    return { status: res.status, body: await res.json() as Reply<T>['body'], headers: res.headers };
  }
  async login(email: string) {
    const r = await this.call('POST', '/session', { email, password: stack.demoPassword });
    assert.equal(r.status, 200, email);
    const cookie = r.headers.get('set-cookie')!;
    assert.match(cookie, /HttpOnly; SameSite=Strict/);
    this.cookie = cookie.split(';')[0]!;
    return this;
  }
}
const as = (tenant: typeof NORTHLINE, role: string) => new Client().login(tenant.users.find(u => u.role === role)!.email);
const health = () => waitFor('API health', async () => (await fetch(stack.base + '/api/v1/health')).ok);
const settled = (c: Client, id: string) => waitFor(`run ${id}`, async () => { const r = await c.call<RunT>('GET', `/runs/${id}`); return !['queued', 'running'].includes(r.body.status) && r.body; });
const drained = () => waitFor('an empty queue', async () => !(await owner.query("SELECT 1 FROM outbox WHERE status='pending'")).rowCount);
async function approved(tenant = NORTHLINE) {
  const { body } = await (await as(tenant, 'sponsor')).call<InitiativeT>('POST', '/initiatives', { title: 'Service desk intake', problem: 'Cases wait too long before anyone sorts them.' });
  assert.equal((await (await as(tenant, 'reviewer')).call('POST', `/initiatives/${body.id}/approve`)).status, 200);
  return body.id;
}

before(async () => {
  stack = await openStack(dir, await freePort(), await freePort());
  owner = new pg.Pool({ connectionString: stack.ownerUrl }); owner.on('error', () => {});
  api = stack.startApi(); worker = stack.startWorker({ WORKER_LEASE_MS: '1000' });
  await health();
});
after(async () => {
  for (const p of [api, worker]) if (p) await stopProcess(p);
  await owner?.end(); await stack?.stopDb(); rmSync(dir, { recursive: true, force: true });
});

test('migrations are applied once and seeding is repeatable', async () => {
  assert.deepEqual(stack.migrated, readdirSync(new URL('../packages/persistence/migrations/', import.meta.url)).sort());
  assert.deepEqual(await migrate(stack.ownerUrl), []);
  const totals = async () => (await owner.query('SELECT (SELECT count(*) FROM app_user) AS users, (SELECT count(*) FROM service_case) AS cases, (SELECT count(*) FROM policy_version) AS policies')).rows[0];
  const before = await totals();
  await seed(stack.ownerUrl, stack.demoPassword);
  assert.deepEqual(await totals(), before);
});

test('unauthenticated, malformed, cross-origin and wrong-password requests are refused', async () => {
  const anon = new Client();
  for (const [m, p] of [['GET', '/runs'], ['POST', '/runs'], ['GET', '/decisions'], ['GET', '/session']] as const) assert.equal((await anon.call(m, p)).status, 401);
  assert.equal((await anon.call('POST', '/session', { email: 'operator@northline.example', password: 'wrong' })).body.error.reason, 'invalid_credentials');
  assert.equal((await anon.call('POST', '/session', { email: 'nobody@northline.example', password: 'wrong' })).body.error.reason, 'invalid_credentials');
  const op = await as(NORTHLINE, 'operator');
  assert.equal((await op.call('POST', '/runs', { initiativeId: 'nope' })).status, 422);
  assert.equal((await op.call('POST', '/runs', { initiativeId: HARBOR.id, tenantId: HARBOR.id })).status, 422, 'a client cannot name a tenant');
  assert.equal((await op.call('GET', '/runs/not-an-id')).status, 422);
  assert.equal((await op.call('GET', '/runs?before=nope')).status, 422);
  assert.equal((await op.call('GET', '/runs/%zz')).body.error.reason, 'invalid_request');
  assert.equal((await op.call('POST', '/runs', { initiativeId: HARBOR.id, task: 'data.unknown' })).body.error.reason, 'unknown_task');
  assert.equal((await op.call('POST', '/runs', { initiativeId: HARBOR.id, input: { extra: 1 } })).body.error.reason, 'invalid_input');
  assert.equal((await (await as(NORTHLINE, 'sponsor')).call('POST', '/initiatives', { title: 'Has a \u0000 inside', problem: 'A character that cannot be stored.' })).status, 422);
  assert.equal((await op.call('POST', '/runs', { initiativeId: HARBOR.id }, { origin: 'https://evil.example' })).body.error.reason, 'cross_origin');
  assert.equal((await op.call('POST', '/runs', { initiativeId: HARBOR.id }, { 'idempotency-key': 'x' })).body.error.reason, 'idempotency_key_required');
});

test('approval needs a second person', async () => {
  const sponsor = await as(NORTHLINE, 'sponsor');
  const { body } = await sponsor.call<InitiativeT>('POST', '/initiatives', { title: 'Self approval', problem: 'Proposer tries to approve their own idea.' });
  const refused = await sponsor.call('POST', `/initiatives/${body.id}/approve`);
  assert.equal(refused.status, 403); assert.equal(refused.body.error.reason, 'separation_of_duties');
  const reviewer = await as(NORTHLINE, 'reviewer');
  assert.equal((await reviewer.call<InitiativeT>('POST', `/initiatives/${body.id}/approve`)).body.status, 'approved');
  assert.equal((await reviewer.call('POST', `/initiatives/${body.id}/approve`)).status, 409);
});

test('allowed and denied runs persist across API, worker and database restarts', async () => {
  const op = await as(NORTHLINE, 'operator'), initiativeId = await approved();
  const start = await op.call<RunT>('POST', '/runs', { initiativeId });
  assert.equal(start.status, 202);
  const done = await settled(op, start.body.id);
  assert.equal(done.status, 'completed');
  assert.deepEqual(done.receipts[0]!.result.byCategory, EXPECTED_CASES[NORTHLINE.id]);
  assert.equal(done.receipts[0]!.result.caseCount, 12);

  const sponsor = await as(NORTHLINE, 'sponsor');
  const proposed = await sponsor.call<InitiativeT>('POST', '/initiatives', { title: 'Not approved yet', problem: 'Nobody has reviewed this one.' });
  const denied = await op.call('POST', '/runs', { initiativeId: proposed.body.id });
  assert.equal(denied.status, 403); assert.equal(denied.body.error.reason, 'initiative_not_approved');
  assert.equal(denied.body.error.correlationId, denied.headers.get('x-correlation-id'));

  const paths = [`/runs/${done.id}`, `/runs/${done.id}/events`, `/runs/${denied.body.error.runId}`, `/runs/${denied.body.error.runId}/events`];
  const read = () => Promise.all(paths.map(async p => (await op.call<any>('GET', p)).body));
  const earlier = await read();
  assert.deepEqual(earlier[1].items.map((e: EventT) => e.type), ['run.queued', 'run.started', 'effect.committed', 'run.completed']);
  assert.equal(new Set(earlier[1].items.map((e: EventT) => e.traceId)).size, 1);
  assert.equal(earlier[2].status, 'denied'); assert.deepEqual(earlier[3].items.map((e: EventT) => e.type), ['policy.denied']);

  await stopProcess(api, 'SIGKILL'); await stopProcess(worker, 'SIGKILL'); await stack.restartDb();
  api = stack.startApi(); worker = stack.startWorker({ WORKER_LEASE_MS: '1000' });
  await health();
  assert.deepEqual(await read(), earlier, 'same session, same records');

  const log = (await (await as(NORTHLINE, 'auditor')).call<{ items: DecisionT[] }>('GET', '/decisions')).body.items;
  assert.ok(log.some(d => d.outcome === 'deny' && d.reasonCode === 'initiative_not_approved' && d.correlationId === denied.body.error.correlationId));
  assert.ok(log.some(d => d.outcome === 'allow' && d.action === 'run.start'));
});

test('one organization cannot see or use another organization\'s records', async () => {
  const initiativeId = await approved(NORTHLINE), op = await as(NORTHLINE, 'operator');
  const run = (await op.call<RunT>('POST', '/runs', { initiativeId })).body;
  const outsider = await as(HARBOR, 'operator');
  for (const p of [`/initiatives/${initiativeId}`, `/runs/${run.id}`, `/runs/${run.id}/events`]) assert.equal((await outsider.call('GET', p)).status, 404, p);
  assert.equal((await outsider.call('POST', '/runs', { initiativeId })).status, 404);
  assert.equal((await (await as(HARBOR, 'reviewer')).call('POST', `/initiatives/${initiativeId}/approve`)).status, 404);
  assert.ok(!(await outsider.call<{ items: RunT[] }>('GET', '/runs')).body.items.some(r => r.id === run.id));
  const log = (await (await as(HARBOR, 'reviewer')).call<{ items: DecisionT[] }>('GET', '/decisions')).body.items;
  assert.ok(log.some(d => d.reasonCode === 'not_found' && d.resourceId === run.id), 'attempt is recorded for the caller\'s organization');

  const own = (await outsider.call<RunT>('POST', '/runs', { initiativeId: await approved(HARBOR) })).body;
  assert.deepEqual((await settled(outsider, own.id)).receipts[0]!.result.byCategory, EXPECTED_CASES[HARBOR.id], 'worker reads only the run\'s organization');
});

test('the database itself enforces the tenant boundary', async () => {
  const tables = (await owner.query("SELECT relname AS t FROM pg_class WHERE relkind='r' AND relnamespace='public'::regnamespace")).rows;
  assert.ok(tables.length >= 14);
  for (const url of [stack.apiUrl, stack.workerUrl]) {
    const pool = new pg.Pool({ connectionString: url });
    try {
      let readable = 0;
      for (const { t } of tables) {
        // Every table is either closed to this role or empty until an organization is set.
        const rows = await pool.query(`SELECT 1 FROM ${t}`).then(r => r.rowCount, (e: Error) => { assert.match(e.message, /permission denied/); return null; });
        if (rows !== null) { readable++; assert.equal(rows, 0, t); }
      }
      assert.ok(readable >= 6);
      const people = await withTenant(pool, HARBOR.id, async tx => (await tx.query('SELECT id FROM app_user ORDER BY id')).rows.map(r => r.id));
      assert.deepEqual(people, HARBOR.users.map(u => u.id));
      const seen = await withTenant(pool, HARBOR.id, async tx => (await tx.query('SELECT DISTINCT tenant_id FROM run')).rows);
      assert.deepEqual(seen, [{ tenant_id: HARBOR.id }]);
      await assert.rejects(pool.query('SELECT password_hash FROM app_user'), /permission denied/);
      await assert.rejects(pool.query('DELETE FROM event'), /permission denied/);
      await assert.rejects(pool.query("UPDATE event SET envelope = '{}'"), /permission denied/);
    } finally { await pool.end(); }
  }
  const pool = new pg.Pool({ connectionString: stack.apiUrl });
  try {
    await assert.rejects(withTenant(pool, HARBOR.id, tx => tx.query("INSERT INTO initiative (id,tenant_id,title,problem,created_by) VALUES (gen_random_uuid(),$1,'x','x',$2)", [NORTHLINE.id, NORTHLINE.users[1]!.id])), /row-level security/);
    await assert.rejects(pool.query('UPDATE session SET revoked_at = NULL'), /permission denied/);
    await assert.rejects(withTenant(pool, HARBOR.id, async tx => { await tx.query('SELECT 1/0').catch(() => {}); return 'saved'; }), /rolled back/, 'a hidden error is never reported as saved');
  } finally { await pool.end(); }
});

test('repeating a request does not repeat the work', async () => {
  const op = await as(NORTHLINE, 'operator'), body = { initiativeId: await approved() }, key = { 'idempotency-key': 'same-key-please' };
  const replies = await Promise.all(Array.from({ length: 5 }, () => op.call<RunT>('POST', '/runs', body, key)));
  assert.deepEqual(new Set(replies.map(r => r.status)), new Set([202]));
  assert.equal(new Set(replies.map(r => r.body.id)).size, 1);
  assert.equal((await op.call('POST', '/runs', { initiativeId: await approved() }, key)).body.error.reason, 'idempotency_key_reused');
});

test('a run survives a worker crash with exactly one receipt', async () => {
  await drained();
  await stopProcess(worker);
  const op = await as(NORTHLINE, 'operator');
  const crashing = stack.startWorker({ WORKER_LEASE_MS: '1000', WORKER_CRASH_AFTER_START: '1' });
  const exited = once(crashing, 'exit');
  const run = (await op.call<RunT>('POST', '/runs', { initiativeId: await approved() })).body;
  assert.equal((await exited)[0], 9);
  const stuck = (await op.call<RunT>('GET', `/runs/${run.id}`)).body;
  assert.equal(stuck.status, 'running'); assert.deepEqual(stuck.receipts, []);
  worker = stack.startWorker({ WORKER_LEASE_MS: '1000' });
  assert.equal((await settled(op, run.id)).status, 'completed');
  assert.deepEqual((await op.call<{ items: EventT[] }>('GET', `/runs/${run.id}/events`)).body.items.map(e => e.type), ['run.queued', 'run.started', 'run.resumed', 'effect.committed', 'run.completed']);
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM effect_receipt WHERE run_id=$1', [run.id])).rows[0].n, 1);
});

test('access removed while a run is queued stops the run and the session', async () => {
  await drained();
  await stopProcess(worker);
  const op = await as(NORTHLINE, 'operator'), user = NORTHLINE.users.find(u => u.role === 'operator')!;
  const run = (await op.call<RunT>('POST', '/runs', { initiativeId: await approved() })).body;
  await owner.query("UPDATE membership SET status='suspended' WHERE user_id=$1", [user.id]);
  try {
    assert.equal((await op.call('GET', '/runs')).status, 401);
    worker = stack.startWorker({ WORKER_LEASE_MS: '1000' });
    const result = await settled(await as(NORTHLINE, 'auditor'), run.id);
    assert.equal(result.status, 'cancelled'); assert.equal(result.reasonCode, 'access_revoked'); assert.deepEqual(result.receipts, []);
  } finally { await owner.query("UPDATE membership SET status='active' WHERE user_id=$1", [user.id]); }
  assert.equal((await op.call('GET', '/runs')).status, 401, 'reinstatement does not revive the old session');
});

test('with no active policy, everything is refused', async () => {
  const op = await as(NORTHLINE, 'operator'), initiativeId = await approved();
  await owner.query('UPDATE policy_version SET active=false WHERE tenant_id=$1', [NORTHLINE.id]);
  try {
    assert.equal((await op.call('POST', '/runs', { initiativeId })).body.error.reason, 'policy_unavailable');
    assert.equal((await op.call('GET', '/runs')).status, 403);
  } finally { await owner.query('UPDATE policy_version SET active=true WHERE tenant_id=$1', [NORTHLINE.id]); }
});

test('a sign-in in progress during a suspension leaves no session', async () => {
  const user = NORTHLINE.users.find(u => u.role === 'operator')!, count = async () => (await owner.query('SELECT count(*)::int AS n FROM session WHERE user_id=$1 AND revoked_at IS NULL', [user.id])).rows[0].n;
  const holder = await owner.connect(), pool = createPool(stack.apiUrl);
  try {
    await holder.query('BEGIN'); await holder.query("UPDATE membership SET status='suspended' WHERE user_id=$1", [user.id]);
    // The password was already accepted; the session is being created while the suspension is saved.
    const starting = pool.query('SELECT start_session($1,$2,8)', ['in-flight', user.id]);
    await waitFor('the sign-in to wait', async () => (await owner.query("SELECT 1 FROM pg_stat_activity WHERE usename='platform_api' AND wait_event_type='Lock'")).rowCount);
    await holder.query('COMMIT'); await starting;
    assert.equal(await count(), 0);
  } finally { holder.release(); await pool.end(); await owner.query("UPDATE membership SET status='active' WHERE user_id=$1", [user.id]); }
});

test('signing out ends the session on the server', async () => {
  const c = await as(NORTHLINE, 'admin');
  assert.equal((await c.call('POST', '/session/revoke')).status, 200);
  assert.equal((await c.call('GET', '/session')).status, 401);
  assert.equal(TENANTS.length, 2);
});

test('a job that keeps killing its worker is stopped', async () => {
  await drained();
  await stopProcess(worker);
  const op = await as(NORTHLINE, 'operator');
  const run = (await op.call<RunT>('POST', '/runs', { initiativeId: await approved() })).body;
  for (let i = 1; i <= 5; i++) {
    const crashing = stack.startWorker({ WORKER_CRASH_AFTER_START: '1' }), [code] = await once(crashing, 'exit');
    assert.equal(code, 9, `attempt ${i}`);
    await owner.query('UPDATE outbox SET available_at = now() WHERE run_id = $1', [run.id]); // skip the wait for the lease
  }
  // Still set to crash if it starts the work: the sixth claim must refuse before that.
  worker = stack.startWorker({ WORKER_CRASH_AFTER_START: '1' });
  const result = await settled(op, run.id);
  assert.deepEqual([result.status, result.reasonCode, result.receipts], ['failed', 'attempts_exhausted', []]);
  assert.equal((await owner.query('SELECT status FROM outbox WHERE run_id = $1', [run.id])).rows[0].status, 'dead');
  assert.equal(worker.exitCode, null);
});

test('access removed just before the effect is saved still stops the run', async () => {
  await drained();
  await stopProcess(worker);
  const op = await as(NORTHLINE, 'operator'), user = NORTHLINE.users.find(u => u.role === 'operator')!;
  const run = (await op.call<RunT>('POST', '/runs', { initiativeId: await approved() })).body;
  const pool = createPool(stack.workerUrl), stop = new AbortController();
  // Runs between the transaction that starts the work and the one that saves its effect.
  const afterStart = async () => { await owner.query("UPDATE membership SET status='suspended' WHERE user_id=$1", [user.id]); };
  const working = runWorker(pool, collectTasks([]), { signal: stop.signal, leaseMs: 30_000, afterStart });
  try {
    const result = await settled(await as(NORTHLINE, 'auditor'), run.id);
    assert.deepEqual([result.status, result.receipts], ['cancelled', []]);
  } finally {
    stop.abort(); await working; await pool.end();
    await owner.query("UPDATE membership SET status='active' WHERE user_id=$1", [user.id]);
    worker = stack.startWorker();
  }
});

test('the timeline shows the policy version that allowed the effect', async () => {
  await stopProcess(worker);
  const op = await as(NORTHLINE, 'operator');
  const run = (await op.call<RunT>('POST', '/runs', { initiativeId: await approved() })).body;
  const activate = async (version: number) => {
    await owner.query('UPDATE policy_version SET active=false WHERE tenant_id=$1', [NORTHLINE.id]);
    await owner.query('UPDATE policy_version SET active=true WHERE tenant_id=$1 AND version=$2', [NORTHLINE.id, version]);
  };
  await owner.query('INSERT INTO policy_version (tenant_id,version,rules) VALUES ($1,2,$2)', [NORTHLINE.id, POLICY]);
  await activate(2);
  try {
    worker = stack.startWorker();
    assert.equal((await settled(op, run.id)).status, 'completed');
    const events = (await op.call<{ items: EventT[] }>('GET', `/runs/${run.id}/events`)).body.items;
    assert.deepEqual(events.filter(e => 'policyVersion' in e.data).map(e => [e.type, e.data.policyVersion]), [['run.queued', 1], ['run.started', 2], ['effect.committed', 2]]);
  } finally { await activate(1); }
});

test('an old refusal can always be found by paging back', async () => {
  const op = await as(HARBOR, 'operator'), reviewer = await as(HARBOR, 'reviewer');
  const first = (await op.call('GET', `/runs/${crypto.randomUUID()}`)).body.error.correlationId;
  for (let i = 0; i < 6; i++) await Promise.all(Array.from({ length: 20 }, () => op.call('GET', `/runs/${crypto.randomUUID()}`)));
  const seen: DecisionT[] = [];
  for (let before: string | null = '', page = 0; before !== null; page++) {
    const r: Reply<Page<DecisionT>> = await reviewer.call('GET', `/decisions${before && `?before=${before}`}`);
    seen.push(...r.body.items); before = r.body.nextCursor;
    assert.ok(page < 10);
  }
  assert.ok(seen.findIndex(d => d.correlationId === first) >= 100);
  assert.equal(new Set(seen.map(d => d.id)).size, seen.length);
  assert.equal(seen.length, (await owner.query('SELECT count(*)::int AS n FROM policy_decision WHERE tenant_id=$1', [HARBOR.id])).rows[0].n);
});

test('refusals can be read on their own, page by page, with what waits for another person', async () => {
  const reviewer = await as(HARBOR, 'reviewer'), seen: DecisionT[] = [];
  await owner.query("INSERT INTO policy_decision (id,tenant_id,actor_id,action,outcome,reason_code,policy_version,correlation_id) VALUES (gen_random_uuid(),$1,$2,'agent.activate','review','risk_approval_required',1,'waits')", [HARBOR.id, HARBOR.users[1]!.id]);
  for (let before: string | null = '', page = 0; before !== null; page++) {
    const r: Reply<Page<DecisionT>> = await reviewer.call('GET', `/decisions?refusals=true${before && `&before=${before}`}`);
    seen.push(...r.body.items); before = r.body.nextCursor; assert.ok(page < 10);
  }
  assert.ok(seen.length > 100 && seen.some(d => d.correlationId === 'waits') && seen.every(d => d.outcome !== 'allow'));
  const count = async (where: string) => (await owner.query(`SELECT count(*)::int AS n FROM policy_decision WHERE tenant_id=$1 AND ${where}`, [HARBOR.id])).rows[0].n;
  assert.equal(new Set(seen.map(d => d.id)).size, await count("outcome <> 'allow'")); assert.ok(await count("outcome = 'allow'") > 0);
  assert.equal((await reviewer.call('GET', '/decisions?refusals=no')).status, 422);
});

test('a module adds a route and a task without editing the API or worker', async () => {
  await drained();
  await stopProcess(worker);
  const apiPool = createPool(stack.apiUrl), workerPool = createPool(stack.workerUrl), stop = new AbortController();
  const app = await createApi(apiPool, [exampleModule]);
  const working = runWorker(workerPool, collectTasks([exampleModule]), { signal: stop.signal, leaseMs: 5000 });
  try {
    const op = await as(NORTHLINE, 'operator'), headers = { cookie: op.cookie }, initiativeId = await approved();
    const start = await app.inject({ method: 'POST', url: '/api/v1/runs', headers: { ...headers, 'idempotency-key': 'module-run-1' }, payload: { initiativeId, task: 'data.count_category', input: { category: 'network' } } });
    assert.equal(start.statusCode, 202, start.body);
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/runs', headers: { ...headers, 'idempotency-key': 'module-run-2' }, payload: { initiativeId, task: 'data.count_category', input: { category: 'nope' } } })).statusCode, 422);
    const run = await settled(op, start.json().id);
    assert.deepEqual(run.receipts.map(r => r.kind).sort(), ['category_check', 'category_count']);
    assert.deepEqual(run.receipts.find(r => r.kind === 'category_count')!.result, { category: 'network', count: EXPECTED_CASES[NORTHLINE.id]!.network });
    const list = (await op.call<Page<RunT>>('GET', '/runs'));
    assert.equal(list.status, 200); assert.equal(list.body.items.filter(r => r.id === run.id).length, 1, 'two receipts, one row');
    const refused = await app.inject({ method: 'POST', url: '/api/v1/runs', headers: { ...headers, 'idempotency-key': 'module-run-3' }, payload: { initiativeId, task: 'data.needs_more', input: { note: 'x' } } });
    assert.deepEqual([refused.statusCode, refused.json().error.reason], [403, 'role_not_permitted']);
    const nul = await app.inject({ method: 'POST', url: '/api/v1/runs', headers: { ...headers, 'idempotency-key': 'module-run-4' }, payload: { initiativeId, task: 'data.needs_more', input: { note: '\0' } } });
    assert.equal(nul.statusCode, 422);
    let deep: unknown = 1; for (let i = 0; i < 3000; i++) deep = [deep];
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/runs', headers: { ...headers, 'idempotency-key': 'module-run-5' }, payload: { initiativeId, input: { deep } } })).statusCode, 422);
    const decisions = async (correlationId: unknown) => (await owner.query('SELECT action, outcome FROM policy_decision WHERE correlation_id = $1', [correlationId])).rows;
    const look = await app.inject({ method: 'POST', url: '/api/v1/runs', headers: { ...headers, 'idempotency-key': 'module-run-6' }, payload: { initiativeId, task: 'data.look' } });
    assert.deepEqual(await decisions(look.headers['x-correlation-id']), [{ action: 'run.start', outcome: 'allow' }], 'starting a task that only reads is still recorded');
    const sponsor = await as(NORTHLINE, 'sponsor');
    const own = (await sponsor.call<InitiativeT>('POST', '/initiatives', { title: 'Own idea', problem: 'Approved through a module route.' })).body;
    const self = await app.inject({ method: 'POST', url: `/api/v1/modules/data/approve/${own.id}`, headers: { cookie: sponsor.cookie, 'idempotency-key': 'module-self-1' } });
    assert.equal(self.statusCode, 403);
    assert.deepEqual(await decisions(self.headers['x-correlation-id']), [{ action: 'initiative.approve', outcome: 'deny' }], 'one answer, not two');
    const missing = await app.inject({ method: 'POST', url: `/api/v1/modules/data/approve/${crypto.randomUUID()}`, headers: { cookie: sponsor.cookie, 'idempotency-key': 'module-self-2' } });
    assert.deepEqual([missing.statusCode, await decisions(missing.headers['x-correlation-id'])], [404, [{ action: 'initiative.approve', outcome: 'deny' }]]);
    const other = await app.inject({ method: 'POST', url: '/api/v1/modules/data/propose', headers: { cookie: sponsor.cookie, 'idempotency-key': 'module-self-3' } });
    assert.deepEqual((await decisions(other.headers['x-correlation-id'])).map(d => `${d.action} ${d.outcome}`).sort(), ['initiative.create allow', 'run.start deny'], 'the route\'s own action is recorded too');
    // The example handler contains no check of its own; its declared action is enforced for it.
    assert.equal((await app.inject({ url: '/api/v1/modules/data/totals', headers })).statusCode, 403);
    const auditor = await as(NORTHLINE, 'auditor');
    assert.equal((await app.inject({ url: '/api/v1/modules/data/totals', headers: { cookie: auditor.cookie } })).statusCode, 200);
    const log = (await auditor.call<Page<DecisionT>>('GET', '/decisions')).body.items;
    for (const action of ['decision.read', 'initiative.create']) assert.ok(log.some(d => d.action === action && d.outcome === 'deny' && d.reasonCode === 'role_not_permitted'), action);
    assert.equal((await app.inject({ url: '/api/v1/modules/data/totals' })).statusCode, 401);
    assert.ok((await app.inject({ url: '/api/v1/openapi.json' })).json().paths['/api/v1/modules/data/totals']);
  } finally { stop.abort(); await working; await app.close(); await apiPool.end(); await workerPool.end(); worker = stack.startWorker(); }
});

test('a module cannot reach outside its own names', () => {
  const route = exampleModule.routes![0]!, task = Object.values(exampleModule.tasks!)[0]!;
  const bad = [{ ...exampleModule, name: 'agents' as const }, { name: 'data' as const, routes: [{ ...route, spec: { ...route.spec, public: true } }] },
    { name: 'data' as const, routes: [{ ...route, spec: { ...route.spec, method: 'POST' as const } }] }, { name: 'data' as const, tasks: { case_intake: task } },
    ...['/api/v1/modules/data/:other', '/api/v1/modules/data/../agents'].map(path => ({ name: 'data' as const, routes: [{ ...route, spec: { ...route.spec, path } }] }))];
  for (const m of bad) assert.throws(() => checkModules([m]));
  assert.throws(() => checkModules([exampleModule, exampleModule]));
});

test('an initiative keeps its owner and the estimates of its plan, and only someone of the organization can own it', async () => {
  const sponsor = await as(NORTHLINE, 'sponsor'), casey = (await (await as(NORTHLINE, 'operator')).call<{ userId: string; name: string }>('GET', '/session')).body, stranger = (await (await as(HARBOR, 'operator')).call<{ userId: string }>('GET', '/session')).body.userId;
  const idea = { title: 'A planned idea', problem: 'Somebody has to answer for it.' }, plan = { hardCostCents: 4_800_000, roiMonths: 9, startDate: '2026-12-01', targetDate: '2027-02-26' };
  const propose = (more: object) => sponsor.call<InitiativeT>('POST', '/initiatives', { ...idea, ...more });
  // Nothing estimated is not zero, and the proposer owns it.
  const bare = (await propose({})).body; assert.deepEqual([bare.owner, bare.createdBy, bare.hardCostCents, bare.roiMonths, bare.startDate, bare.targetDate], [bare.createdBy, bare.createdBy, null, null, null, null]);
  const full = await propose({ ...plan, ownerId: casey.userId }); assert.equal(full.status, 201);
  const read = (await sponsor.call<InitiativeT>('GET', `/initiatives/${full.body.id}`)).body;
  assert.deepEqual({ owner: read.owner, hardCostCents: read.hardCostCents, roiMonths: read.roiMonths, startDate: read.startDate, targetDate: read.targetDate }, { owner: casey.name, ...plan });
  assert.equal((await propose({ hardCostCents: 0, startDate: '2027-01-01', targetDate: '2027-01-01' })).status, 201, 'no cost, and one day, are both possible');
  const before = (await owner.query('SELECT count(*)::int AS n FROM initiative')).rows[0].n;
  for (const [more, reason] of [[{ ownerId: stranger }, 'owner_not_found'], [{ startDate: '2027-02-01', targetDate: '2027-01-31' }, 'invalid_body'], [{ hardCostCents: -1 }, 'invalid_body'], [{ hardCostCents: 1.5 }, 'invalid_body'],
    [{ roiMonths: 0 }, 'invalid_body'], [{ roiMonths: 121 }, 'invalid_body'], [{ startDate: '2027-02-30' }, 'invalid_body'], [{ owner: 'Casey Lin' }, 'invalid_body']] as const) {
    const r = await propose(more); assert.deepEqual([r.status, r.body.error.reason], [422, reason], JSON.stringify(more));
  }
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM initiative')).rows[0].n, before, 'nothing refused was saved');
});
