// Invitations, the stop switch, and what happens when access changes while work is being saved. Real PostgreSQL, API and worker code.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { z } from 'zod';
import { createServer as createApi } from '../apps/api/server.ts';
import { runWorker } from '../apps/worker/worker.ts';
import { HARBOR, NORTHLINE, POLICY } from '../fixtures/seed.ts';
import { collectTasks, judge, ok, refuse, type PlatformModule } from '../packages/module-kit/index.ts';
import { createPool, holdAccess, withTenant, type Tx } from '../packages/persistence/index.ts';
import { newToken, sha256 } from '../packages/security/credentials.ts';
import { openStack, waitFor } from '../scripts/local.ts';

const port = await new Promise<number>(r => { const s = createServer().listen(0, '127.0.0.1', () => { const a = s.address() as { port: number }; s.close(() => r(a.port)); }); });
const dir = mkdtempSync(join(tmpdir(), 'platform-people-')), PASSWORD = 'a long test password';
let stack: Awaited<ReturnType<typeof openStack>>, owner: pg.Pool, apiPool: pg.Pool, workerPool: pg.Pool, app: FastifyInstance, n = 0;
const id = (role: string, org = NORTHLINE) => org.users.find(u => u.role === role)!.id;
const inTenant = <T>(work: (tx: Tx) => Promise<T>, org = NORTHLINE) => withTenant(apiPool, org.id, work);
const setMember = (user: string, role: string | null, suspend: boolean, org = NORTHLINE) => inTenant(async tx => (await tx.query('SELECT set_membership($1,$2,$3) AS r', [user, role, suspend])).rows[0].r, org);
/** Test cleanup only. The product cannot do this. */
const restore = (user: string) => owner.query("UPDATE membership SET status='active' WHERE user_id=$1", [user]);
const stopSwitch = (stopped: boolean) => inTenant(tx => tx.query('SELECT set_stopped($1,$2,NULL)', [stopped, id('admin')]));
const post = (url: string, payload: object, cookie = '') => app.inject({ method: 'POST', url: `/api/v1${url}`, payload, headers: { cookie, 'idempotency-key': `people-key-${++n}` } });
async function login(email: string, password = stack.demoPassword) {
  const r = await post('/session', { email, password });
  return { status: r.statusCode, body: r.json(), cookie: String(r.headers['set-cookie'] ?? '').split(';')[0]! };
}
const as = (role: string, org = NORTHLINE) => login(org.users.find(u => u.role === role)!.email).then(r => { assert.equal(r.status, 200); return r.cookie; });
async function invite(email: string, role = 'operator', org = NORTHLINE) {
  const token = newToken();
  const user = await inTenant(async tx => (await tx.query('SELECT invite_member($1,$2,$3,$4,$5,72,$6) AS u', [crypto.randomUUID(), email, 'New Person', role, sha256(token), id('admin', org)])).rows[0].u as string | null, org);
  return { token, user };
}
const accept = (token: string) => post('/invitations/accept', { token, password: PASSWORD });
async function queued(extra: object = {}) {
  const idea = (await post('/initiatives', { title: 'Service desk intake', problem: 'Cases wait too long to be sorted.' }, await as('sponsor'))).json();
  assert.equal((await post(`/initiatives/${idea.id}/approve`, {}, await as('reviewer'))).statusCode, 200);
  const run = await post('/runs', { initiativeId: idea.id, ...extra }, await as('operator'));
  assert.equal(run.statusCode, 202, run.body);
  return run.json().id as string;
}
const runRow = async (run: string) => (await owner.query('SELECT status, reason_code AS reason, (SELECT count(*)::int FROM effect_receipt e WHERE e.run_id = r.id) AS receipts FROM run r WHERE id=$1', [run])).rows[0];
const waiting = (what: string) => waitFor(what, async () => (await owner.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND datname='platform'")).rowCount);

// Pauses inside the transaction that saves its effect, so a test can act at that exact moment.
let reached = () => {}, release = Promise.resolve();
const slow: PlatformModule = { name: 'data', tasks: { 'data.slow': { action: 'run.start', input: z.strictObject({}), execute: async () => { reached(); await release; return [{ kind: 'slow_effect', result: {} }]; } } } };
async function whileSaving(during: () => Promise<unknown>) {
  const run = await queued({ task: 'data.slow' }), stop = new AbortController();
  let go = () => {}; release = new Promise<void>(r => { go = r; });
  const paused = new Promise<void>(r => { reached = r; });
  const working = runWorker(workerPool, collectTasks([slow]), { signal: stop.signal, leaseMs: 30_000 });
  try {
    await paused;
    let saved = false;
    const change = during().then(() => { saved = true; });
    await waiting('the change to wait for the effect');
    assert.equal(saved, false); assert.equal((await runRow(run)).receipts, 0);
    go(); await change;
    assert.deepEqual(await runRow(run), { status: 'completed', reason: null, receipts: 1 }, 'the effect was saved before the change was');
  } finally { go(); stop.abort(); await working; }
}

before(async () => {
  stack = await openStack(dir, port, 1);
  owner = createPool(stack.ownerUrl); apiPool = createPool(stack.apiUrl); workerPool = createPool(stack.workerUrl);
  app = await createApi(apiPool, [slow]);
});
after(async () => { await app?.close(); for (const p of [owner, apiPool, workerPool]) await p?.end(); await stack?.stopDb(); rmSync(dir, { recursive: true, force: true }); });

test('an invitation works once, only for its person, and only while it is valid', async () => {
  const { token, user } = await invite('new.person@northline.example', 'auditor');
  assert.equal((await login('new.person@northline.example', PASSWORD)).status, 401, 'cannot sign in before accepting');
  assert.equal((await accept(newToken())).json().error.reason, 'invitation_invalid');
  assert.equal((await post('/invitations/accept', { token, password: 'short' })).statusCode, 422);
  assert.equal((await accept(token)).statusCode, 200);
  const signedIn = await login('new.person@northline.example', PASSWORD);
  assert.deepEqual([signedIn.body.userId, signedIn.body.role, signedIn.body.tenantId], [user, 'auditor', NORTHLINE.id]);
  assert.equal((await accept(token)).json().error.reason, 'invitation_invalid');
  const log = (await owner.query("SELECT outcome FROM policy_decision WHERE action='membership.accept' AND actor_id=$1 ORDER BY decided_at", [user])).rows.map(r => r.outcome);
  assert.deepEqual(log, ['allow'], 'a used link does no work and leaves no record');

  const late = await invite('late@northline.example');
  await owner.query("UPDATE invitation SET created_at = now() - interval '5 days', expires_at = now() WHERE user_id=$1", [late.user]);
  assert.equal((await accept(late.token)).statusCode, 403);
  const again = await invite('late@northline.example', 'sponsor');
  assert.equal(again.user, late.user);
  const latest = await invite('late@northline.example', 'sponsor');
  assert.equal((await accept(again.token)).statusCode, 403, 'a newer link replaces the older one');
  assert.equal(await setMember(late.user!, null, true), 'ok');
  assert.equal((await accept(latest.token)).statusCode, 403, 'withdrawn');
  assert.equal((await invite(NORTHLINE.users[0]!.email)).user, null, 'already a member');
  assert.equal((await invite(NORTHLINE.users[0]!.email, 'admin', HARBOR)).user, null, 'belongs to another organization');
});

test('two people opening one invitation at the same moment: one succeeds', async () => {
  const { token } = await invite('race@northline.example');
  const codes = await Promise.all(Array.from({ length: 5 }, () => accept(token).then(r => r.statusCode)));
  assert.deepEqual(codes.sort(), [200, 403, 403, 403, 403]);
});

test('an invitation waits while the platform is stopped or has no policy', async () => {
  const { token } = await invite('waits@northline.example');
  await stopSwitch(true);
  try { assert.equal((await accept(token)).json().error.reason, 'platform_stopped'); } finally { await stopSwitch(false); }
  await owner.query('UPDATE policy_version SET active=false WHERE tenant_id=$1', [NORTHLINE.id]);
  try { assert.equal((await accept(token)).json().error.reason, 'policy_unavailable'); } finally { await owner.query('UPDATE policy_version SET active=true WHERE tenant_id=$1', [NORTHLINE.id]); }
  assert.equal((await accept(token)).statusCode, 200, 'a refusal does not use it up');
});

test('stopping refuses new work, cancels queued work and leaves reading and other organizations alone', async () => {
  const run = await queued(), op = await as('operator'), sponsor = await as('sponsor');
  await stopSwitch(true);
  const stop = new AbortController(), working = runWorker(workerPool, collectTasks([slow]), { signal: stop.signal, leaseMs: 5000 });
  try {
    assert.equal((await post('/initiatives', { title: 'While stopped', problem: 'Should be refused right now.' }, sponsor)).json().error.reason, 'platform_stopped');
    await waitFor('the queued run to end', async () => (await runRow(run)).status === 'cancelled');
    assert.deepEqual(await runRow(run), { status: 'cancelled', reason: 'platform_stopped', receipts: 0 });
    assert.equal((await app.inject({ url: `/api/v1/runs/${run}`, headers: { cookie: op } })).statusCode, 200);
    assert.equal((await app.inject({ url: '/api/v1/session', headers: { cookie: op } })).json().platformStopped, true);
    assert.equal((await post('/initiatives', { title: 'Another organization', problem: 'Is not affected by the stop.' }, await as('sponsor', HARBOR))).statusCode, 201);
  } finally { stop.abort(); await working; await stopSwitch(false); }
});

test('a stop waits for an effect being saved', () => whileSaving(() => stopSwitch(true)).finally(() => stopSwitch(false)));
test('a suspension waits for an effect being saved', () => whileSaving(() => setMember(id('operator'), null, true)).finally(() => restore(id('operator'))));

test('a request already past sign-in is refused if access changes before it is saved', async () => {
  const sponsor = await as('sponsor'), holder = await owner.connect();
  try {
    await holder.query('BEGIN'); await holder.query("SELECT set_config('app.tenant_id', $1, true)", [NORTHLINE.id]); await holder.query('SELECT lock_organization(true)');
    const pending = post('/initiatives', { title: 'In flight', problem: 'Sent just before the suspension.' }, sponsor);
    await waiting('the request to wait');
    await holder.query("UPDATE membership SET status='suspended' WHERE user_id=$1", [id('sponsor')]); await holder.query('COMMIT');
    assert.equal((await pending).statusCode, 401);
    assert.equal((await owner.query("SELECT 1 FROM initiative WHERE title='In flight'")).rowCount, 0);
  } finally { holder.release(); await restore(id('sponsor')); }
});

test('changing a role ends the session', async () => {
  const cookie = await as('auditor');
  assert.equal(await setMember(id('auditor'), 'operator', false), 'ok');
  try { assert.equal((await app.inject({ url: '/api/v1/session', headers: { cookie } })).statusCode, 401); } finally { await setMember(id('auditor'), 'auditor', false); }
});

test('an organization always keeps an active admin, even when two leave at once', async () => {
  assert.equal(await setMember(id('admin'), null, true), 'last_admin');
  assert.equal(await setMember(id('admin'), 'operator', false), 'last_admin');
  assert.equal(await setMember(id('admin', HARBOR), null, true), 'not_found', 'another organization');
  const { token, user } = await invite('second.admin@northline.example', 'admin');
  assert.equal(await setMember(id('admin'), null, true), 'last_admin', 'an invited admin does not count');
  assert.equal((await accept(token)).statusCode, 200);
  const results = await Promise.all([setMember(id('admin'), null, true), setMember(user!, null, true)]);
  assert.deepEqual(results.sort(), ['last_admin', 'ok']);
  await restore(id('admin')); await setMember(user!, null, true);
});

test('nobody becomes active without accepting, and a suspended person returns only by a new invitation, as a new identity', async () => {
  const never = await invite('never.accepted@northline.example', 'admin');
  assert.equal(await setMember(never.user!, null, true), 'ok');
  assert.equal(await setMember(never.user!, 'admin', false), 'ok');
  assert.equal((await owner.query('SELECT status FROM membership WHERE user_id=$1', [never.user])).rows[0].status, 'suspended');
  assert.equal(await setMember(id('admin'), null, true), 'last_admin');

  const first = await invite('returning@northline.example', 'sponsor'); await accept(first.token);
  assert.equal((await login('returning@northline.example', PASSWORD)).status, 200);
  assert.equal(await setMember(first.user!, null, true), 'ok');
  const second = await invite('returning@northline.example', 'auditor');
  assert.notEqual(second.user, first.user, 'whoever holds the link does not become the old person');
  assert.equal((await login('returning@northline.example', PASSWORD)).status, 401, 'the old password is gone');
  assert.equal((await accept(second.token)).statusCode, 200);
  const back = (await login('returning@northline.example', PASSWORD)).body;
  assert.deepEqual([back.role, back.userId], ['auditor', second.user]);
  assert.deepEqual((await owner.query('SELECT m.status, u.retired_at IS NOT NULL AS retired FROM app_user u JOIN membership m ON m.user_id=u.id WHERE u.id=$1', [first.user])).rows[0], { status: 'suspended', retired: true });

  const seeded = NORTHLINE.users.find(u => u.role === 'auditor')!;
  await setMember(seeded.id, null, true); await owner.query("UPDATE app_user SET status='suspended' WHERE id=$1", [seeded.id]);
  assert.equal((await invite(seeded.email)).user, null, 'an account blocked by the owner cannot be replaced');
  await owner.query("UPDATE app_user SET status='active' WHERE id=$1", [seeded.id]); await restore(seeded.id);

  const mistaken = await invite('wrong.place@northline.example'); await setMember(mistaken.user!, null, true);
  assert.ok((await invite('wrong.place@northline.example', 'operator', HARBOR)).user, 'a withdrawn address can be invited elsewhere');
});

test('a steady stream of overlapping work cannot keep a stop waiting', async () => {
  let running = true, saved = 0;
  const streams = Array.from({ length: 5 }, async (_, i) => {
    await new Promise(r => setTimeout(r, i * 60));
    while (running) await inTenant(async tx => { await holdAccess(tx, id('operator'), 'act'); await new Promise(r => setTimeout(r, 300)); }).then(() => { saved++; });
  });
  try {
    await waitFor('the stream', async () => saved >= 5);
    const start = Date.now(), before = saved;
    await stopSwitch(true);
    assert.ok(Date.now() - start < 1500, `stopped after ${Date.now() - start} ms`); assert.ok(saved - before <= 10, `${saved - before} saved first`);
  } finally { running = false; await Promise.all(streams); await stopSwitch(false); }
});

test('while one organization is locked, others keep working and nothing is lost', async () => {
  const waitingRun = await queued(), op = await as('sponsor'), other = await as('sponsor', HARBOR), holder = await owner.connect(), stop = new AbortController();
  await holder.query('BEGIN'); await holder.query("SELECT set_config('app.tenant_id', $1, true)", [NORTHLINE.id]); await holder.query('SELECT lock_organization(true)');
  const working = runWorker(workerPool, collectTasks([slow]), { signal: stop.signal, leaseMs: 60_000 });
  try {
    const start = Date.now();
    const blocked = Array.from({ length: 12 }, () => post('/initiatives', { title: 'Blocked', problem: 'Waits for the organization lock.' }, op));
    const free = await app.inject({ url: '/api/v1/initiatives', headers: { cookie: other } });
    assert.equal(free.statusCode, 200); assert.ok(Date.now() - start < 6000);
    for (const r of await Promise.all(blocked)) assert.deepEqual([r.statusCode, r.json().error.reason, r.headers['retry-after']], [503, 'organization_busy', '2']);
    await waitFor('the job to be put back', async () => (await owner.query("SELECT 1 FROM outbox WHERE run_id=$1 AND attempts=0 AND status='pending' AND available_at > now()", [waitingRun])).rowCount);
    await holder.query('COMMIT');
    await waitFor('the run to finish', async () => (await runRow(waitingRun)).status === 'completed');
  } finally { await holder.query('ROLLBACK').catch(() => {}); holder.release(); stop.abort(); await working; }
});

test('a flood from one locked organization leaves connections and the worker free for others', async () => {
  const mine = [await queued(), await queued(), await queued(), await queued()], ids = NORTHLINE.id;
  const sponsor = await as('sponsor'), other = await as('sponsor', HARBOR), holder = await owner.connect(), stop = new AbortController();
  const idea = (await post('/initiatives', { title: 'Elsewhere', problem: 'Another organization keeps working.' }, other)).json().id;
  await post(`/initiatives/${idea}/approve`, {}, await as('reviewer', HARBOR)); const harborOperator = await as('operator', HARBOR);
  await holder.query('BEGIN'); await holder.query("SELECT set_config('app.tenant_id', $1, true)", [ids]); await holder.query('SELECT lock_organization(true)');
  let flooding = true; const flood = Array.from({ length: 60 }, async () => { while (flooding) await post('/initiatives', { title: 'Flood', problem: 'Retries without waiting.' }, sponsor); });
  const working = runWorker(workerPool, collectTasks([slow]), { signal: stop.signal, leaseMs: 60_000 });
  try {
    await new Promise(r => setTimeout(r, 300));
    for (let i = 0; i < 5; i++) { const start = Date.now(); assert.equal((await app.inject({ url: '/api/v1/initiatives', headers: { cookie: other } })).statusCode, 200); assert.ok(Date.now() - start < 1000, `read took ${Date.now() - start} ms`); }
    const run = (await post('/runs', { initiativeId: idea }, harborOperator)).json().id, start = Date.now();
    await waitFor('the other organization\'s run', async () => (await runRow(run)).status === 'completed');
    assert.ok(Date.now() - start < 5000, `run took ${Date.now() - start} ms`);
  } finally { flooding = false; await holder.query('ROLLBACK'); holder.release(); await Promise.all(flood); }
  try { for (const run of mine) await waitFor('a delayed run', async () => (await runRow(run)).status === 'completed'); } finally { stop.abort(); await working; }
});

test('someone without permission for a change is refused at once, even while work is being saved', async () => {
  // The only change route here that needs a sign-in belongs to a module, so this test brings one.
  const changer: PlatformModule = { name: 'agents', routes: [{ spec: { method: 'POST', path: '/api/v1/modules/agents/stop', summary: 'Test', idempotent: true, response: z.object({ done: z.boolean() }), status: 200 }, action: 'platform.stop', handler: async () => ({ status: 200, body: { done: true } }) }] };
  const other = await createApi(apiPool, [changer]), auditor = await as('auditor'), admin = await as('admin'), holder = await owner.connect();
  const send = (cookie: string) => other.inject({ method: 'POST', url: '/api/v1/modules/agents/stop', headers: { cookie, 'idempotency-key': `people-key-${++n}` } });
  try {
    await holder.query('BEGIN'); await holder.query("SELECT set_config('app.tenant_id', $1, true)", [NORTHLINE.id]); await holder.query('SELECT lock_organization(true)');
    const start = Date.now(), refused = await Promise.all(Array.from({ length: 14 }, () => send(auditor)));
    assert.ok(Date.now() - start < 1500, `refused after ${Date.now() - start} ms`);
    for (const r of refused) { assert.equal(r.statusCode, 403); assert.equal((await owner.query('SELECT 1 FROM policy_decision WHERE correlation_id=$1', [r.headers['x-correlation-id']])).rowCount, 1); }
    // People who may make the change wait, but only two of them hold a connection.
    const allowed = Array.from({ length: 6 }, () => send(admin));
    await waiting('a change to wait'); await new Promise(r => setTimeout(r, 300));
    assert.equal((await owner.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type='Lock' AND usename='platform_api'")).rows[0].n, 2);
    await holder.query('COMMIT');
    assert.deepEqual((await Promise.all(allowed)).map(r => r.statusCode), [200, 200, 200, 200, 200, 200]);
  } finally { await holder.query('ROLLBACK').catch(() => {}); holder.release(); await other.close(); }
});

test('a route that judges but does not record fails instead of logging the wrong answer', async () => {
  const forgetful: PlatformModule = { name: 'data', routes: [{ spec: { method: 'POST', path: '/api/v1/modules/data/forget', summary: 'Test', idempotent: true, response: z.object({}), status: 200 }, action: 'initiative.create',
    handler: async c => (await judge(c, 'initiative.approve', { id: null, proposerId: null, status: null })).allow ? ok({}) : refuse(c, 403, 'forbidden', 'facts_missing') }] };
  const other = await createApi(apiPool, [forgetful]);
  try {
    const r = await other.inject({ method: 'POST', url: '/api/v1/modules/data/forget', headers: { cookie: await as('sponsor'), 'idempotency-key': 'forgetful-1' } });
    assert.equal(r.statusCode, 500);
    assert.equal((await owner.query('SELECT 1 FROM policy_decision WHERE correlation_id=$1', [r.headers['x-correlation-id']])).rowCount, 0);
  } finally { await other.close(); }
});

test('several workers setting jobs aside do not block each other', async () => {
  for (let i = 0; i < 6; i++) await queued();
  const deadlocks = async () => (await owner.query("SELECT deadlocks::int AS n FROM pg_stat_database WHERE datname='platform'")).rows[0].n, before = await deadlocks();
  const holder = await owner.connect(), stop = new AbortController();
  await holder.query('BEGIN'); await holder.query("SELECT set_config('app.tenant_id', $1, true)", [NORTHLINE.id]); await holder.query('SELECT lock_organization(true)');
  const workers = Array.from({ length: 4 }, () => runWorker(workerPool, collectTasks([slow]), { signal: stop.signal, leaseMs: 60_000 }));
  try {
    await new Promise(r => setTimeout(r, 6000));
    await holder.query('COMMIT');
    await waitFor('every job', async () => !(await owner.query("SELECT 1 FROM outbox WHERE status='pending'")).rowCount);
    assert.equal(await deadlocks(), before);
  } finally { await holder.query('ROLLBACK').catch(() => {}); holder.release(); stop.abort(); await Promise.all(workers); }
});

test('a task that fails to get its own lock still uses up its attempts', async () => {
  const run = await queued({ task: 'data.slow' }), stop = new AbortController(), holder = await owner.connect();
  const grabby = new Map(collectTasks([slow])); grabby.set('data.slow', { ...grabby.get('data.slow')!, execute: async ({ tx, runId }) => { await tx.query("SELECT set_config('lock_timeout','50',true)"); await tx.query('SELECT pg_advisory_xact_lock(99)'); return [{ kind: 'never', result: { runId } }]; } });
  await holder.query('BEGIN'); await holder.query('SELECT pg_advisory_xact_lock(99)');
  const working = runWorker(workerPool, grabby, { signal: stop.signal, leaseMs: 60_000 });
  try {
    await waitFor('the attempt to be counted', async () => { const { attempts, last_error } = (await owner.query('SELECT attempts, last_error FROM outbox WHERE run_id=$1', [run])).rows[0]; return attempts >= 1 && last_error; });
  } finally { stop.abort(); await working; await holder.query('ROLLBACK'); holder.release(); await owner.query("UPDATE outbox SET status='dead' WHERE run_id=$1", [run]); }
});

test('hung work loses its lock, so a stop cannot be held up for good', async () => {
  const hung = withTenant(apiPool, NORTHLINE.id, async tx => {
    // PostgreSQL keeps the timer it started with, so switch it off before shortening it.
    for (const ms of ['0', '1500']) await tx.query("SELECT set_config('transaction_timeout', $1, true)", [ms]);
    await holdAccess(tx, id('operator'), 'act'); await new Promise(r => setTimeout(r, 6000)); await tx.query('SELECT 1');
  });
  const failed = assert.rejects(hung);
  await waitFor('the lock to be held', async () => (await owner.query("SELECT 1 FROM pg_stat_activity WHERE state='idle in transaction' AND usename='platform_api'")).rowCount);
  const start = Date.now(); await stopSwitch(true);
  assert.ok(Date.now() - start < 4500); await stopSwitch(false); await failed;
  assert.equal((await inTenant(tx => tx.query("SELECT current_setting('transaction_timeout') AS t"))).rows[0].t, '20s');
});

test('the API cannot change people except through the narrow functions', async () => {
  for (const sql of ["UPDATE membership SET role='admin'", "INSERT INTO membership (tenant_id,user_id,role) SELECT tenant_id,user_id,role FROM membership", "UPDATE app_user SET name='x'", 'SELECT token_hash FROM invitation', 'UPDATE invitation SET used_at=NULL', 'DELETE FROM platform_state', 'UPDATE platform_state SET stopped=false', 'SELECT lock_organization(true)'])
    await assert.rejects(inTenant(tx => tx.query(sql)), /permission denied/, sql);
  await assert.rejects(apiPool.query("SELECT invite_member(gen_random_uuid(),'x@y.example','x','admin','h',1,gen_random_uuid())"), /No organization/);
  await assert.rejects(workerPool.query("SELECT set_membership(gen_random_uuid(),'admin',false)"), /permission denied/);
});

test('an existing database gains the new policies and stop switch without losing old versions', async () => {
  const client = await owner.connect(), read = (f: string) => readFileSync(new URL(`../packages/persistence/migrations/${f}`, import.meta.url), 'utf8');
  // The policy as it was then: later modules' actions arrive with their own migrations.
  const before007 = Object.fromEntries(Object.entries(POLICY.allow).filter(([a]) => /^(initiative|run|decision|membership|policy)\./.test(a)));
  const { 'membership.invite': _i, 'membership.change': _c, 'policy.draft': _d, 'policy.activate': _a, ...allow } = before007;
  const people = { ...POLICY, allow: { ...allow, 'membership.invite': ['admin'], 'membership.change': ['admin'] } };
  try {
    // An older database, rebuilt in its own schema.
    await client.query('BEGIN'); await client.query('CREATE SCHEMA older'); await client.query('SET LOCAL search_path = older');
    const local = (sql: string) => sql.replaceAll('search_path = public', 'search_path = older').replaceAll('ON SCHEMA public', 'ON SCHEMA older');
    for (const f of ['001_foundation.sql', '002_run_tasks_and_sessions.sql', '003_sign_in_race.sql']) await client.query(local(read(f)));
    for (const [org, rules] of [[NORTHLINE, { ...POLICY, allow }], [HARBOR, 'unreadable']] as const) {
      await client.query('INSERT INTO organization VALUES ($1,$2)', [org.id, org.name]);
      await client.query('INSERT INTO policy_version (tenant_id,version,rules,active) VALUES ($1,1,$2,true)', [org.id, JSON.stringify(rules)]);
    }
    for (const f of ['004_people_and_stop.sql', '005_returning_people.sql']) await client.query(local(read(f)));
    const rows = (await client.query('SELECT tenant_id, version, active, rules FROM policy_version ORDER BY tenant_id, version')).rows;
    assert.deepEqual(rows, [{ tenant_id: NORTHLINE.id, version: 1, active: false, rules: { ...POLICY, allow } }, { tenant_id: NORTHLINE.id, version: 2, active: true, rules: people }, { tenant_id: HARBOR.id, version: 1, active: true, rules: 'unreadable' }]);
    assert.equal((await client.query('SELECT 1 FROM platform_state WHERE NOT stopped')).rowCount, 2);
    await client.query(local(read('006_policies.sql')));
    const now = (await client.query('SELECT version, active, rules, based_on, activated_at IS NOT NULL AS used FROM policy_version WHERE tenant_id=$1 ORDER BY version', [NORTHLINE.id])).rows;
    assert.deepEqual(now, [{ version: 1, active: false, rules: { ...POLICY, allow }, based_on: null, used: true }, { version: 2, active: false, rules: people, based_on: null, used: true }, { version: 3, active: true, rules: { ...POLICY, allow: before007 }, based_on: 2, used: true }]);
    for (const f of readdirSync(new URL('../packages/persistence/migrations/', import.meta.url)).sort().filter(f => f > '007')) await client.query(local(read(f)));
    const { rows: [last] } = await client.query('SELECT version, rules, based_on FROM policy_version WHERE tenant_id=$1 AND active', [NORTHLINE.id]);
    assert.deepEqual([last.rules, last.based_on], [POLICY, last.version - 1]);
  } finally { await client.query('ROLLBACK'); client.release(); }
});
