// The real start command, started and stopped the ways people do it. Each start uses the data the one before left, so a database left running or broken fails the next one.
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, watch, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import nodeTest, { after, type TestContext } from 'node:test';
import pg from 'pg';
import { ROOT, waitFor } from '../scripts/local.ts';

/** The test that a line of code runs in. A test that is over its time goes on in the background, so each start and each wait first asks whether its test has ended. */
const current = new AsyncLocalStorage<AbortSignal>();
const test = (name: string, { timeout }: { timeout: number }, run: (t: TestContext) => Promise<void>) => void nodeTest(name, { timeout: Number(process.env.START_TEST_MS ?? timeout) }, t => current.run(t.signal, () => run(t)));
const check = () => { if (current.getStore()?.aborted) throw Error('This test has already ended.'); };

const freePort = () => new Promise<number>(r => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => r(port)); }); });
const dir = mkdtempSync(join(tmpdir(), 'platform-start-')), port = await freePort(), db = await freePort(), A = '/modules/ai-infrastructure';
const env = { ...process.env, PLATFORM_DIR: dir, PLATFORM_PORT: String(port), PLATFORM_DB_PORT: String(db) };
// npm start without its build step, so that this cannot replace files another test is reading.
const WAYS = { npx: ['npx', 'tsx', 'scripts/start.ts'], npm: ['npm', 'start', '--ignore-scripts'], tsx: [join(ROOT, 'node_modules/.bin/tsx'), 'scripts/start.ts'], node: [process.execPath, '--import', 'tsx', 'scripts/start.ts'] };
/** Everything running that has this test's folder or database in its environment or command. The API and the worker know only the database. */
const running = () => execFileSync('ps', ['axeww', '-o', 'pid=,args='], { encoding: 'utf8', maxBuffer: 1e8 }).split('\n').filter(l => (l.includes(dir) || l.includes(`127.0.0.1:${db}/`)) && !l.includes('ps axeww'));

function start(way: keyof typeof WAYS, ready = true, more: Record<string, string> = {}) {
  check(); let out = ''; const [command, ...args] = WAYS[way] as [string, ...string[]];
  // A group of its own, as a terminal gives each command.
  const child = spawn(command, args, { cwd: ROOT, env: { ...env, ...more }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { out += d; });
  const exited = new Promise<number | string | null>(r => child.once('exit', (code, signal) => r(code ?? signal)));
  const p = { exited, text: () => out, one: (s: NodeJS.Signals) => process.kill(child.pid!, s), group: (s: NodeJS.Signals) => process.kill(-child.pid!, s), deaf: () => { child.stdout.destroy(); child.stderr.destroy(); } };
  return ready ? waitFor('the platform', async () => out.includes('Press Ctrl+C'), 60_000).then(() => p, e => { throw Error(`${e.message}\n${out}`); }) : Promise.resolve(p);
}
type Started = Awaited<ReturnType<typeof start>>;
/** Ended, with nothing left behind by the time the command itself is over. */
async function stopped(p: Started, codes: (number | string | null)[] = [0]) {
  const code = await Promise.race([p.exited, new Promise(r => setTimeout(r, 40_000, 'still running'))]);
  assert.ok(codes.includes(code as number), `exit ${code}\n${p.text()}`); assert.deepEqual(running(), []);
  assert.doesNotMatch(p.text(), /job failed|waiting for database|TERMINATION NOTICE|unexpectedly/);
}
const pidOf = (file: string) => Number(running().find(l => l.includes(file) && !l.includes('sh -c'))?.trim().split(' ')[0] ?? 0);
/** The same, for a process that is about to get a signal. Signal 0 or -0 would go to this test's own group, so a process that `ps` misses is looked for again, and never taken for 0. */
const alive = (file: string) => { for (let i = 0; i < 50; i++) { const pid = pidOf(file); if (pid > 1) return pid; } throw Error(`${file} is not running:\n${running().join('\n')}`); };
const secrets = () => JSON.parse(readFileSync(join(dir, 'env.json'), 'utf8')) as { owner: string; demoPassword: string };
async function sql(text: string) { const c = new pg.Client({ connectionString: `postgresql://platform_owner:${secrets().owner}@127.0.0.1:${db}/platform` }); await c.connect(); try { return (await c.query(text)).rows; } finally { await c.end(); } }
let n = 0; const base = `http://127.0.0.1:${port}/api/v1`;
async function post(cookie: string, path: string, body: object = {}) { const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}`, 'idempotency-key': `start-test-${++n}`, cookie }, body: JSON.stringify(body) }); assert.ok(r.ok, `${path} ${r.status}`); return r; }
const as = async (who: string) => (await post('', '/session', { email: `${who}@northline.example`, password: secrets().demoPassword })).headers.get('set-cookie')!.split(';')[0]!;
const idOf = async (r: Promise<Response>) => (await (await r).json()).id as string;
let idea = '', model = '';
/** A run whose first call is open. The model never answers: two attempts of 1.5 seconds each. */
async function openCall() {
  const operator = await as('operator');
  if (!model) {
    const [sponsor, reviewer] = [await as('sponsor'), await as('reviewer')];
    idea = await idOf(post(sponsor, '/initiatives', { title: 'Stop during a call', problem: 'The answer must still be saved.' })); await post(reviewer, `/initiatives/${idea}/approve`); await post(sponsor, `${A}/budget`, { monthlyMicros: 100_000_000, requestsPerMinute: 60, expectedVersion: 0 });
    model = await idOf(post(operator, `${A}/models`, { provider: 'simulated-a', name: 'sim-stalls', version: '1', location: 'local', maxClassification: 'internal', maxInputTokens: 2000, maxOutputTokens: 100, timeoutMs: 1500, inputPrice: 1, outputPrice: 1, fallbackId: null })); await post(reviewer, `${A}/models/${model}/approve`);
  }
  const run = await idOf(post(operator, '/runs', { initiativeId: idea, task: 'ai-infrastructure.test_request', input: { modelId: model, sample: 'printer' } }));
  await waitFor('the call', async () => (await sql(`SELECT 1 FROM outside_call WHERE run_id='${run}' AND status='started'`)).length);
  return run;
}
const calls = async (run: string) => (await sql(`SELECT o.status, m.reason FROM outside_call o JOIN model_call m ON m.run_id=o.run_id AND m.step=o.step WHERE o.run_id='${run}' ORDER BY m.attempt`)).map(r => `${r.status} ${r.reason}`);
const TIMED_OUT = 'succeeded provider_timeout';
/** The next start: the call was saved as it ended, nothing followed it before the stop, and the run then goes on by itself without having lost a try. */
async function goesOn(run: string) {
  await waitFor('the run to end', async () => (await sql(`SELECT 1 FROM run WHERE id='${run}' AND status='completed'`)).length);
  assert.deepEqual(await calls(run), [TIMED_OUT, TIMED_OUT]); assert.equal((await sql(`SELECT attempts FROM outbox WHERE run_id='${run}'`))[0].attempts, 1);
  const types = (await sql(`SELECT envelope->>'type' AS t FROM event WHERE run_id='${run}' ORDER BY seq`)).map(r => r.t);
  assert.deepEqual(types.slice(0, 7), ['run.queued', 'run.started', 'call.started', 'call.succeeded', 'run.resumed', 'call.started', 'call.succeeded']);
  await sql(`DELETE FROM model_call WHERE run_id='${run}'`); // Or five timeouts in a row would pause the provider.
}
after(async () => {
  // Only after a failed test. Everything listed has this test's own folder or database in its environment or command.
  await waitFor('everything to end', async () => { const left = running(); for (const l of left) try { process.kill(Number(l.trim().split(' ')[0]), 'SIGKILL'); } catch { /* It has ended. */ } return !left.length; });
  rmSync(dir, { recursive: true, force: true }); });

let before: string | undefined;
for (const way of ['npm', 'tsx', 'node'] as const) for (const [how, send] of [['SIGTERM', p => p.one('SIGTERM')], ['Ctrl+C', p => p.group('SIGINT')], ['two SIGTERMs to the group', p => { p.group('SIGTERM'); setTimeout(() => { try { p.group('SIGTERM'); } catch { /* It has ended. */ } }, 300); }]] as [string, (p: Started) => void][])
  test(`${way}, stopped by ${how} during a call: the call is saved, nothing is left running, and the next start goes on`, { timeout: 120_000 }, async () => {
    const p = await start(way);
    try { if (before) await goesOn(before); before = await openCall(); } finally { send(p); }
    await stopped(p, way === 'npm' ? [0, 130, 143, 'SIGTERM', 'SIGINT'] : [0]);
  });

test('killed outright, started by npx, or stopped while still starting: the platform ends in order', { timeout: 120_000 }, async () => {
  let p = await start('node'); try { await goesOn(before!); before = await openCall(); } finally { p.one('SIGKILL'); }
  await p.exited; await waitFor('everything to end', async () => !running().length); assert.doesNotMatch(p.text(), /job failed|waiting for database/);
  p = await start('npx'); p.one('SIGTERM'); await p.exited; await waitFor('everything to end', async () => !running().length); // npx itself may end first.
  p = await start('node', false); await waitFor('the database', async () => running().some(l => l.includes('bin/postgres'))); p.one('SIGTERM'); await stopped(p);
  p = await start('node'); try { await goesOn(before); } finally { p.one('SIGTERM'); } await stopped(p);
});

test('signals sent straight to the worker, or to the platform behind the start process, do not end a call', { timeout: 120_000 }, async () => {
  const p = await start('node');
  try {
    const run = await openCall(), worker = alive('apps/worker/main.ts');
    process.kill(worker, 'SIGTERM'); await new Promise(r => setTimeout(r, 200)); process.kill(worker, 'SIGTERM');
    await goesOn(run); // The platform starts another worker.
    before = await openCall(); process.kill(alive('scripts/stack.ts'), 'SIGTERM'); assert.equal(await p.exited, 0, p.text()); assert.deepEqual(running(), []); assert.match(p.text(), /stopped before the next step/);
  } finally { try { p.one('SIGTERM'); } catch { /* It has ended. */ } }
  assert.doesNotMatch(p.text(), /job failed|waiting for database/);
});

/** Stops at moments from the first millisecond until after the platform is ready, so also while each process is still loading. */
const HOW: [string, (p: Started) => void][] = [['SIGTERM', p => p.one('SIGTERM')], ['Ctrl+C', p => p.group('SIGINT')], ['SIGKILL of the front process', p => { const front = pidOf('scripts/start.ts'); if (front) process.kill(front, 'SIGKILL'); else p.one('SIGKILL'); }]];
for (const way of ['node', 'npm'] as const) for (const [how, send] of HOW)
  test(`${way}, stopped by ${how} at any moment of the start: everything ends`, { timeout: 240_000 }, async () => {
    for (const ms of [1, 60, 120, 200, 300, 400, 500, 600, 700, 800, 950, 1100, 1300, 1600, 2000]) {
      const p = await start(way, false); await new Promise(r => setTimeout(r, ms));
      try { send(p); } catch { /* It has ended. */ }
      await p.exited; await waitFor(`everything to end after a stop at ${ms} ms`, async () => !running().length, 30_000).catch(e => { throw Error(`${e.message}\n${running().join('\n')}\n${p.text()}`); });
      assert.doesNotMatch(p.text(), /ESRCH|ended early|job failed/);
    }
  });

/** The platform process, found within its first moments and frozen. */
async function loading() { for (;;) { check(); const pid = pidOf('scripts/stack.ts'); if (pid) { process.kill(pid, 'SIGSTOP'); return pid; } await new Promise(r => setTimeout(r, 1)); } }
test('a stop while the platform is still loading, and npm ending before the platform starts', { timeout: 120_000 }, async () => {
  // Frozen just after it was started, so that the stop surely comes before it listens, whatever the speed of the machine.
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    const p = await start('node', false), stack = await loading(); p.one(signal); await new Promise(r => setTimeout(r, 100)); process.kill(stack, 'SIGCONT');
    await p.exited; await waitFor('everything to end', async () => !running().length, 30_000);
  }
  // Frozen while loading, it cannot read the closed channel. A later signal is then waiting for it all the same.
  const p = await start('node', false), stack = await loading();
  try {
    const waiting = () => (parseInt(/^ShdPnd:\s*(\w+)/m.exec(readFileSync(`/proc/${stack}/status`, 'utf8'))![1]!.slice(-4), 16) >> 14) % 2 === 1; // SIGTERM is number 15.
    p.one('SIGTERM'); await new Promise(r => setTimeout(r, 200)); assert.ok(!waiting(), 'the first signal only closes the channel');
    p.one('SIGTERM'); await waitFor('the later signal', async () => waiting(), 5000);
  } finally { process.kill(stack, 'SIGCONT'); }
  assert.equal(await p.exited, 0, p.text()); assert.deepEqual(running(), []);
  // As if npm had been killed while this command was loading: its variables are there, and no process of that name above.
  const orphan = async (file: string, script: string) => { const c = spawn('sh', ['-c', `(sleep 0.3; exec "${process.execPath}" --import tsx scripts/start.ts) >"${dir}/${file}" 2>&1 &`], { cwd: ROOT, env: { ...env, npm_lifecycle_event: 'start', npm_lifecycle_script: script, npm_config_user_agent: 'npm/10' }, stdio: 'ignore' }); await new Promise(r => c.once('exit', r)); };
  await orphan('orphan', 'exec node --import tsx scripts/start.ts');
  await waitFor('the message', async () => readFileSync(join(dir, 'orphan'), 'utf8').includes('npm ended before the platform started')); await waitFor('everything to end', async () => !running().length);
  // The variables of another npm command, as in a terminal that it opened, do not matter.
  await orphan('inherited', 'vite dev'); await waitFor('the platform', async () => readFileSync(join(dir, 'inherited'), 'utf8').includes('Press Ctrl+C'), 60_000);
  process.kill(alive('scripts/start.ts'), 'SIGTERM'); await waitFor('everything to end', async () => !running().length);
});

test('a start that cannot work says why in plain words, and changes nothing', { timeout: 120_000 }, async () => {
  const refused = async (more: Record<string, string>, reason: RegExp) => { const p = await start('node', false, more); assert.equal(await p.exited, 1, p.text()); assert.match(p.text(), reason); assert.doesNotMatch(p.text(), /Error|\n +at /); };
  const p = await start('node'), all = running().length;
  try {
    await refused({}, /already running \(process \d+\)[^]*Ctrl\+C/);
    assert.equal(running().length, all, 'the first start is untouched'); assert.ok((await fetch(`${base}/health`)).ok, 'the portal still answers');
    await refused({ PLATFORM_DIR: join(dir, 'other') }, new RegExp(`Port ${port}, for the portal, is in use[^]*PLATFORM_PORT=`));
    await refused({ PLATFORM_DIR: join(dir, 'other'), PLATFORM_PORT: String(await freePort()) }, new RegExp(`Port ${db}, for the database, is in use[^]*PLATFORM_DB_PORT=`));
    for (const bad of ['70000', '0', 'x']) await refused({ PLATFORM_DIR: join(dir, 'other'), PLATFORM_PORT: bad }, /PLATFORM_PORT must be a whole number from 1 to 65535/);
    assert.ok(!existsSync(join(dir, 'other')), 'a refused start writes nothing');
  } finally { p.one('SIGTERM'); } await stopped(p);
});

/** Does what the message says, as a person would. */
const follow = (said: string) => execFileSync('sh', ['-c', /run: (.*)/.exec(said)![1]!], { cwd: ROOT, env, encoding: 'utf8' });
const numbers = (said: string) => /run: kill (?:-INT )?([\d ]+)/.exec(said)?.[1]!.split(' ').map(Number) ?? [];
test('stack.ts killed: the front process stops the rest. Both killed: the next start stops nothing, and its advice works', { timeout: 120_000 }, async () => {
  let p = await start('node'); const run = await openCall();
  // Someone else is connected, and the database would wait for them.
  const other = new pg.Client({ connectionString: `postgresql://platform_owner:${secrets().owner}@127.0.0.1:${db}/platform` }); other.on('error', () => {}); await other.connect(); process.kill(alive('scripts/stack.ts'), 'SIGKILL'); const killed = performance.now();
  assert.equal(await p.exited, 1, p.text()); assert.ok(performance.now() - killed < 14_000, 'it did not wait for them'); assert.deepEqual(running(), []); assert.match(p.text(), /ended early/); assert.doesNotMatch(p.text(), /job failed|waiting for database/);
  p = await start('node'); await waitFor('the run to end', async () => (await sql(`SELECT 1 FROM run WHERE id='${run}' AND status='completed'`)).length);
  assert.equal((await calls(run))[0], 'succeeded connection_lost'); // The simulated provider was in stack.ts and ended with it. The worker still saved that.
  const [front, stack] = [alive('scripts/start.ts'), alive('scripts/stack.ts')]; process.kill(front, 'SIGKILL'); process.kill(stack, 'SIGKILL'); await p.exited;
  let advice: string | undefined;
  try {
    await waitFor('both to end', async () => !pidOf('scripts/stack.ts')); const left = running().length; assert.ok(left >= 3, 'database, API and worker are left');
    p = await start('node', false); assert.equal(await p.exited, 1, p.text()); assert.equal(running().length, left, 'nothing was stopped');
    advice = p.text(); assert.match(advice, /not running, but parts of an earlier one are/); assert.equal(numbers(advice).length, 3, advice);
  } finally { if (advice) follow(advice); }
  await waitFor('everything to end', async () => !running().length);
  // Only the database left, with someone connected.
  p = await start('node'); const all = ['scripts/start.ts', 'scripts/stack.ts', 'apps/api/main.ts', 'apps/worker/main.ts'].map(f => alive(f)), last = new pg.Client({ connectionString: `postgresql://platform_owner:${secrets().owner}@127.0.0.1:${db}/platform` }); last.on('error', () => {}); await last.connect();
  for (const pid of all) process.kill(pid, 'SIGKILL'); await p.exited; await waitFor('them to end', async () => !pidOf('main.ts') && !pidOf('scripts/stack.ts'));
  p = await start('node', false); await p.exited; assert.match(p.text(), /run: kill -INT \d+\n/); follow(p.text()); await waitFor('everything to end', async () => !running().length);
  p = await start('node'); p.one('SIGTERM'); await stopped(p);
});

test('open connections do not hold up a stop, and a call in progress is still saved', { timeout: 120_000 }, async () => {
  const p = await start('node'); await sql('DELETE FROM model_call'); // Timeouts of earlier tests, which could pause the provider.
  const run = await openCall(), login = JSON.stringify({ email: 'operator@northline.example', password: secrets().demoPassword }), head = `Host: 127.0.0.1:${port}\r\n`;
  // Nothing sent, half a request, half a body, and a sign-in that is being answered on a connection to be kept.
  const all = await Promise.all(['', `GET /api/v1/health HTTP/1.1\r\n${head}`, `POST /api/v1/session HTTP/1.1\r\n${head}Content-Type: application/json\r\nContent-Length: 500\r\n\r\n{`].map(async text => { const c = connect(port, '127.0.0.1'); c.on('error', () => {}); await new Promise<void>(r => c.once('connect', () => r())); if (text) c.write(text); return c; }));
  // The sign-in cannot save its session until this lets go of the table.
  const held = async () => {
    const lock = new pg.Client({ connectionString: `postgresql://platform_owner:${secrets().owner}@127.0.0.1:${db}/platform` }); lock.on('error', () => {}); await lock.connect(); await lock.query('BEGIN; LOCK TABLE session IN ACCESS EXCLUSIVE MODE');
    const answer = fetch(`${base}/session`, { method: 'POST', headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` }, body: login }).then(async r => [r.status, typeof await r.json()], () => 'cut off');
    await waitFor('the sign-in to wait', async () => (await sql("SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND usename = 'platform_api'")).length); return { lock, answer };
  };
  const { lock, answer } = await held();
  const asked = performance.now(); p.one('SIGTERM'); await new Promise(r => setTimeout(r, 500)); await lock.query('COMMIT'); await lock.end(); await stopped(p); assert.ok(performance.now() - asked < 20_000, `${performance.now() - asked} ms`);
  assert.deepEqual(await answer, [200, 'object']); for (const c of all) c.destroy();
  // One that never gets the table is given up.
  const q = await start('node'); let never; try { await goesOn(run); never = await held(); } finally { q.one('SIGTERM'); } await stopped(q); assert.equal(await never.answer, 'cut off'); await never.lock.end().catch(() => {});
});

test('only a process proven to belong to this folder is named, however the folder is spelled', { timeout: 180_000 }, async () => {
  const more = { PLATFORM_DIR: join(dir, "caf\u00e9 'x'"), LC_ALL: 'C', LANG: 'C' }, elsewhere = { PLATFORM_DIR: join(dir, 'elsewhere') };
  // The saved number of an earlier version, now that of a process with the same file name.
  mkdirSync(elsewhere.PLATFORM_DIR); const p = await start('node', true, more); let q;
  try {
    const stack = alive('scripts/stack.ts'); writeFileSync(join(elsewhere.PLATFORM_DIR, 'platform.pid'), String(stack));
    q = await start('node', false, elsewhere); await q.exited; assert.deepEqual(numbers(q.text()), [], q.text()); assert.match(q.text(), /is in use by another program/);
    q = await start('node', false, more); await q.exited; assert.match(q.text(), /already running/); assert.deepEqual(numbers(q.text()), [stack]);
    // Both killed: accents do not hide what is left.
    process.kill(alive('scripts/start.ts'), 'SIGKILL'); process.kill(stack, 'SIGKILL'); await p.exited; await waitFor('both to end', async () => !pidOf('scripts/stack.ts'));
    q = await start('node', false, more); await q.exited; assert.equal(numbers(q.text()).length, 3, q.text()); follow(q.text());
  } finally { try { p.one('SIGTERM'); } catch { /* It has ended. */ } }
  await waitFor('everything to end', async () => !running().length, 40_000);
  // Started without start.ts, so its own command does not name the folder. Its database does.
  const bare = spawn(process.execPath, ['--import', 'tsx', 'scripts/stack.ts'], { cwd: ROOT, env, stdio: 'ignore' }), ended = new Promise(r => bare.once('exit', r));
  try { await waitFor('the portal', async () => (await fetch(`${base}/health`)).ok, 60_000); q = await start('node', false); await q.exited; assert.match(q.text(), /already running/); assert.deepEqual(numbers(q.text()), [bare.pid]); } finally { bare.kill('SIGTERM'); }
  await ended; assert.deepEqual(running(), []);
});

test('two starts in the same moment: one goes on, the other says why not', { timeout: 120_000 }, async () => {
  const both = [await start('node', false), await start('node', false)], stacks = () => running().filter(l => l.includes('scripts/stack.ts')).map(l => Number(l.trim().split(' ')[0])).sort((a, b) => a - b);
  // The later one is held while the first one looks around and sees it. The first must go on all the same, or both would give way.
  await waitFor('both', async () => stacks().length === 2); const later = stacks()[1]!; process.kill(later, 'SIGSTOP');
  try { await waitFor('the first one', async () => both.some(p => p.text().includes('Press Ctrl+C')), 60_000); } finally { process.kill(later, 'SIGCONT'); }
  await waitFor('one of them', async () => both.some(p => p.text().includes('Press Ctrl+C')) && both.some(p => p.text().includes('already running')), 60_000);
  for (const p of both) try { p.one('SIGTERM'); } catch { /* It has ended. */ }
  assert.deepEqual((await Promise.all(both.map(p => p.exited))).sort(), [0, 1]); assert.deepEqual(running(), []);
});

test('a first start killed halfway: the next start says so, deletes nothing, and its advice works', { timeout: 240_000 }, async () => {
  for (const all of [true, false]) {
    const more = { PLATFORM_DIR: join(dir, `half's ${all}`) }, data = join(more.PLATFORM_DIR, 'pgdata');
    let p = await start('node', false, more); await waitFor('the first files', async () => { check(); return existsSync(join(data, 'global/pg_control')); });
    const stack = alive('scripts/stack.ts'), initdb = all ? null : alive('initdb --pgdata'); if (initdb) process.kill(initdb, 'SIGSTOP'); p.one('SIGKILL'); process.kill(all ? -stack : stack, 'SIGKILL'); await p.exited;
    if (!all) { await waitFor('only initdb to be left', async () => !pidOf('scripts/stack.ts')); p = await start('node', false, more); await p.exited; assert.match(p.text(), /still being set up/); assert.deepEqual(numbers(p.text()), []); process.kill(initdb!, 'SIGCONT'); }
    await waitFor('everything to end', async () => !running().length, 60_000); const files = readdirSync(data);
    p = await start('node', false, more); assert.equal(await p.exited, 1, p.text()); assert.match(p.text(), /is incomplete\. Its first start was cut short/); assert.doesNotMatch(p.text(), /Error|\n +at /);
    assert.deepEqual(readdirSync(data), files, 'nothing was deleted'); assert.deepEqual(running(), []);
    if (all) { rmSync(join(more.PLATFORM_DIR, 'database-unfinished')); p = await start('node', false, more); assert.equal(await p.exited, 1, p.text()); assert.match(p.text(), /is incomplete\.\n/); } // As an earlier version leaves it.
    assert.match(follow(p.text()), /Local data removed/); p = await start('node', true, more);
    // It is not deleted while it is in use.
    assert.throws(() => execFileSync('npm', ['run', 'db:reset'], { cwd: ROOT, env: { ...env, ...more }, stdio: 'pipe' })); assert.ok((await fetch(`${base}/health`)).ok, 'the portal still answers'); p.one('SIGTERM'); await stopped(p);
  }
});

test('a damaged database: the start says why, and both Ctrl+C and the front process can end it', { timeout: 240_000 }, async () => {
  const more = { PLATFORM_DIR: join(dir, 'damaged') }, map = join(more.PLATFORM_DIR, 'pgdata/global/pg_filenode.map'), pid = join(more.PLATFORM_DIR, 'pgdata/postmaster.pid');
  let p = await start('node', true, more); const stack = alive('scripts/stack.ts'); p.one('SIGKILL'); process.kill(-stack, 'SIGKILL'); await p.exited; await waitFor('everything to end', async () => !running().length); writeFileSync(map, '');
  const says = () => waitFor('the reason', async () => /The database cannot be used: [^]*It says: (FATAL|PANIC): .*pg_filenode\.map/.test(p.text()), 40_000).catch(e => { throw Error(`${e.message}\n${p.text()}`); });
  // By itself.
  p = await start('node', false, more); await says(); assert.equal(await p.exited, 1, p.text()); assert.deepEqual(running(), []); assert.ok(!existsSync(pid), 'it was told to end at once, not killed');
  // Asked to stop while it is trying.
  p = await start('node', false, more); await says(); const asked = performance.now(); p.group('SIGINT'); await p.exited; assert.deepEqual(running(), []); assert.ok(performance.now() - asked < 60_000);
  // stack.ts killed, so that start.ts is alone with it.
  p = await start('node', false, more); await says(); process.kill(alive('scripts/stack.ts'), 'SIGKILL'); assert.equal(await p.exited, 1, p.text()); assert.deepEqual(running(), []); assert.ok(!existsSync(pid));
});

test('after a restart of the computer the old number of the database belongs to another program: the start says so, and its advice works and keeps the data', { timeout: 240_000 }, async () => {
  const more = { PLATFORM_DIR: join(dir, "restart's") }, pid = join(more.PLATFORM_DIR, 'pgdata/postmaster.pid'), other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); let p = await start('node', true, more);
  const query = async (text: string) => { const { owner } = JSON.parse(readFileSync(join(more.PLATFORM_DIR, 'env.json'), 'utf8')), c = new pg.Client({ connectionString: `postgresql://platform_owner:${owner}@127.0.0.1:${db}/platform` }); await c.connect(); try { return (await c.query(text)).rows; } finally { await c.end(); } };
  try {
    await query("CREATE TABLE kept AS SELECT 'still here' AS text");
    for (const thread of [true, false]) {
      // As a power cut leaves it.
      const stack = alive('scripts/stack.ts'); p.one('SIGKILL'); process.kill(-stack, 'SIGKILL'); await p.exited; await waitFor('everything to end', async () => !running().length);
      const number = thread ? readdirSync(`/proc/${other.pid}/task`).find(t => t !== String(other.pid))! : String(other.pid), left = readFileSync(pid, 'utf8').replace(/^\d+/, number); writeFileSync(pid, left);
      p = await start('node', false, more); assert.equal(await p.exited, 1, p.text()); assert.match(p.text(), new RegExp(`still names process ${number}\\. That number now belongs to another program`)); assert.doesNotMatch(p.text(), /Error|\n +at |db:reset/); assert.equal(readFileSync(pid, 'utf8'), left, 'nothing was deleted'); assert.deepEqual(running(), []);
      follow(p.text()); p = await start('node', true, more); assert.deepEqual(await query('SELECT text FROM kept'), [{ text: 'still here' }]);
    }
    p.one('SIGTERM'); await stopped(p);
    // What nothing here foresees is told in PostgreSQL's own words.
    const note = join(more.PLATFORM_DIR, 'started-on'), was = readFileSync(note, 'utf8'); writeFileSync(note, 'of another start');
    const seen: string[] = [], watcher = watch(note, () => { seen.push(readFileSync(note, 'utf8')); });
    writeFileSync(pid, ''); p = await start('node', false, more); assert.equal(await p.exited, 1, p.text()); assert.match(p.text(), /The database did not start\. FATAL: .*postmaster\.pid.*\nThe data is kept/); assert.doesNotMatch(p.text(), /Error|\n +at /); assert.deepEqual(running(), []); assert.equal(readFileSync(note, 'utf8'), 'of another start', 'a refused start does not say that it was the last one'); watcher.close(); assert.ok(seen.includes(''), 'while it was trying, nobody could know');
    writeFileSync(pid, '999999999\n'); p = await start('node', true, more); assert.equal(readFileSync(note, 'utf8'), was, 'one that works does'); p.one('SIGTERM'); await stopped(p);
  } finally { other.kill(); }
});

test('as root, which PostgreSQL does not allow, the start says so', { timeout: 120_000 }, async t => {
  // Root only in a user space of its own, which not every system allows.
  const run = (folder: string) => spawnSync('unshare', ['-Ur', ...WAYS.node], { cwd: ROOT, env: { ...env, PLATFORM_DIR: join(dir, folder) }, encoding: 'utf8', timeout: 60_000 });
  if (spawnSync('unshare', ['-Ur', 'true']).status !== 0) return t.skip('unshare does not work here');
  const said = (r: ReturnType<typeof run>, what: RegExp) => { const text = r.stdout + r.stderr; assert.equal(r.status, 1, text); assert.match(text, what); assert.match(text, /root/); assert.doesNotMatch(text, /\n +at |still running/); };
  said(run('root'), /The database could not be set up\. /); const p = await start('node', true, { PLATFORM_DIR: join(dir, 'was-user') }); p.one('SIGTERM'); await stopped(p); said(run('was-user'), /The database did not start\. .*\nThe data is kept/);
});

test('with nobody reading what it prints, the platform still saves a call and ends in order', { timeout: 120_000 }, async () => {
  let p = await start('node'); await sql('DELETE FROM model_call'); p.deaf();
  // The API writes a line for each request, and stack.ts one when it replaces a worker.
  for (let i = 0; i < 3; i++) { assert.ok((await fetch(`${base}/health`)).ok); await new Promise(r => setTimeout(r, 100)); }
  const first = await openCall(), worker = alive('apps/worker/main.ts'); process.kill(worker, 'SIGTERM'); await waitFor('another worker', async () => ![0, worker].includes(pidOf('apps/worker/main.ts'))); await goesOn(first);
  let run = await openCall(); p.one('SIGTERM'); assert.equal(await p.exited, 0); assert.deepEqual(running(), []);
  p = await start('node'); await goesOn(run); run = await openCall(); p.deaf(); process.kill(alive('scripts/stack.ts'), 'SIGKILL'); await p.exited; assert.deepEqual(running(), []);
});

test('without ps the reset leaves a running platform alone', { timeout: 120_000 }, async () => {
  const p = await start('node'), empty = join(dir, 'empty'); mkdirSync(empty);
  try { assert.throws(() => execFileSync(process.execPath, ['--import', 'tsx', 'scripts/reset.ts'], { cwd: ROOT, env: { ...env, PATH: empty }, stdio: 'pipe', encoding: 'utf8' }), /ps does not work here/); assert.ok(await as('operator'), 'people can still sign in'); assert.ok(existsSync(join(dir, 'env.json'))); } finally { p.one('SIGTERM'); } await stopped(p);
});

test('a start that fails leaves nothing running, and a folder that an unknown database may use is not deleted', { timeout: 120_000 }, async () => {
  const more = { PLATFORM_DIR: join(dir, 'failing') }, secrets = join(more.PLATFORM_DIR, 'env.json'), pid = join(more.PLATFORM_DIR, 'pgdata/postmaster.pid');
  let p = await start('node', true, more); p.one('SIGTERM'); await stopped(p);
  const right = readFileSync(secrets, 'utf8'); writeFileSync(secrets, JSON.stringify({ ...JSON.parse(right), owner: 'wrong' }));
  p = await start('node', false, more); assert.equal(await Promise.race([p.exited, new Promise(r => setTimeout(r, 45_000, 'still running'))]), 1, p.text()); assert.match(p.text(), /password authentication failed/); assert.deepEqual(running(), []);
  const reset = () => execFileSync('npm', ['run', 'db:reset'], { cwd: ROOT, env: { ...env, ...more }, stdio: 'pipe', encoding: 'utf8' });
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', 'postgres'], { stdio: 'ignore' });
  try { writeFileSync(pid, `${other.pid}\n`); assert.throws(reset, /may be a database that is using/); assert.ok(existsSync(secrets), 'nothing was deleted'); } finally { other.kill(); await new Promise(r => other.once('exit', r)); }
  assert.match(reset(), /Local data removed/); assert.ok(!existsSync(more.PLATFORM_DIR), 'a number of a process that has ended does not matter');
});

test('a test here that runs out of time starts nothing more and leaves nothing running', { timeout: 120_000 }, async () => {
  const inner = join(dir, 'inner'); mkdirSync(inner); const { NODE_TEST_CONTEXT: _, ...rest } = process.env; let out = '';
  const c = spawn(process.execPath, ['--import', 'tsx', '--test', '--test-name-pattern', '^node, stopped by SIGTERM at any moment', 'tests/start.test.ts'], { cwd: ROOT, env: { ...rest, TMPDIR: inner, START_TEST_MS: '2500' }, stdio: ['ignore', 'pipe', 'pipe'] });
  c.stdout.on('data', d => { out += d; }); assert.equal(await new Promise(r => c.once('exit', r)), 1); assert.match(out, /timed out after 2500ms/);
  await new Promise(r => setTimeout(r, 1000)); assert.deepEqual(running(), []);
  assert.deepEqual(readdirSync(inner).filter(f => f.startsWith('platform-start-')), [], 'a later start would have made the folder again');
});
