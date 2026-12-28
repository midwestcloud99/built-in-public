// The platform against a PostgreSQL it did not start, as a hosted service would give it: a database with an owner, and the two roles with passwords that are given.
// No cloud is used. The database here is an embedded one that this test starts and stops itself, and the platform is told nothing about that.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import pg from 'pg';
import { MARKETS } from '../fixtures/markets.ts';
import { EXTERNAL, EXTERNAL_NAMES, externalOf, hide } from '../scripts/external-config.ts';
import { openStack, ROOT, waitFor } from '../scripts/local.ts';

const freePort = () => new Promise<number>(r => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => r(port)); }); });
const dir = mkdtempSync(join(tmpdir(), 'platform-external-')), folder = join(dir, 'folder'), port = await freePort(), db = await freePort(), base = `http://127.0.0.1:${port}/api/v1`;
const PASSWORD = 'a-demo-password-of-the-test', OWNER = 'owner-secret-of-the-test';
let host: Awaited<ReturnType<typeof openStack>>, admin: pg.Client, urls: Record<string, string>, secrets: string[];
/** The database of the "hosted service", as its administrator. */
const sql = async (text: string, database = 'hosted') => { const c = new pg.Client({ connectionString: host.ownerUrl.replace(/\/platform$/, `/${database}`) }); await c.connect(); try { return (await c.query(text)).rows; } finally { await c.end(); } };
/** Everything running that has the platform's folder or the hosted database in its environment or command. The database itself has neither. */
const running = () => execFileSync('ps', ['axeww', '-o', 'pid=,args='], { encoding: 'utf8', maxBuffer: 1e8 }).split('\n').filter(l => (l.includes(folder) || l.includes(`127.0.0.1:${db}/hosted`)) && !l.includes('ps axeww'));
const databaseRuns = () => execFileSync('ps', ['axww', '-o', 'args='], { encoding: 'utf8', maxBuffer: 1e8 }).split('\n').some(l => /(^|\/)postgres -D /.test(l) && l.includes(join(dir, 'host')));

before(async () => {
  host = await openStack(join(dir, 'host'), db, 1);
  // What the hosted service gives: an owner that is no superuser, a database of its own, and the two roles the migrations name. Their passwords are set here, by the service, once.
  await sql(`CREATE ROLE hosted_owner LOGIN NOSUPERUSER PASSWORD '${OWNER}'`, 'postgres'); await sql('CREATE DATABASE hosted OWNER hosted_owner', 'postgres');
  const at = (url: string) => url.replace(/\/platform$/, '/hosted');
  urls = { [EXTERNAL.owner]: `postgresql://hosted_owner:${OWNER}@127.0.0.1:${db}/hosted`, [EXTERNAL.api]: at(host.apiUrl), [EXTERNAL.worker]: at(host.workerUrl), [EXTERNAL.demoPassword]: PASSWORD };
  secrets = [PASSWORD, OWNER, 'postgresql://', 'postgres://', ...[host.apiUrl, host.workerUrl, host.ownerUrl].map(u => new URL(u).password)];
});
after(async () => {
  await waitFor('everything to end', async () => { const left = running(); for (const l of left) try { process.kill(Number(l.trim().split(' ')[0]), 'SIGKILL'); } catch { /* It has ended. */ } return !left.length; }).catch(() => {});
  await host?.stopDb(); rmSync(dir, { recursive: true, force: true });
});

function start(more: Record<string, string | undefined> = {}, command = ['scripts/start.ts']) {
  const { NODE_TEST_CONTEXT: _, ...rest } = process.env; let out = '';
  const child = spawn(process.execPath, ['--import', 'tsx', ...command], { cwd: ROOT, env: { ...rest, PLATFORM_DIR: folder, PLATFORM_DEMO_DIR: join(dir, 'demo'), PLATFORM_PORT: String(port), PLATFORM_RELEASE_CHECKS: '0', ...urls, ...more }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { out += d; });
  const exited = new Promise<number | string | null>(r => child.once('exit', (code, signal) => r(code ?? signal)));
  return { exited, text: () => out, stop: () => process.kill(child.pid!, 'SIGTERM'), ready: () => waitFor('the platform', async () => out.includes('Press Ctrl+C'), 150_000).catch(e => { throw Error(`${e.message}\n${out}`); }) };
}
/** Nothing that was given in confidence is in what the command printed. */
const discreet = (text: string) => { for (const s of secrets) assert.ok(!text.includes(s), `the output holds something secret (${s.slice(0, 3)}…)`); };
async function refused(more: Record<string, string | undefined>, reason: RegExp, command?: string[]) {
  const p = start(more, command); assert.equal(await p.exited, 1, p.text()); assert.match(p.text(), reason); assert.doesNotMatch(p.text(), /\n +at /); discreet(p.text()); assert.deepEqual(running(), []);
}
const tables = async () => (await sql("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'"))[0].n as number;

test('a configuration that is only partly there is refused, and says which variables are missing', { timeout: 120_000 }, async () => {
  await refused({ [EXTERNAL.worker]: undefined }, new RegExp(`Not set: ${EXTERNAL.worker}\\.`));
  await refused({ [EXTERNAL.owner]: '', [EXTERNAL.api]: undefined, [EXTERNAL.worker]: undefined }, new RegExp(`Not set: ${EXTERNAL.owner}, ${EXTERNAL.api}, ${EXTERNAL.worker}\\.`));
  assert.equal(externalOf({}), null, 'with none of them the database on this computer is used');
  assert.equal(await tables(), 0, 'nothing was written'); assert.ok(!existsSync(folder), 'and no folder was made');
});

test('an address on another computer must be encrypted with a checked certificate, and two roles may not be the same', () => {
  const far = (role: string, query = '') => `postgresql://${role}:pw-${role}-secret@db.example.invalid/app${query}`, set = (query: string, more: Record<string, string> = {}) => ({ [EXTERNAL.owner]: far('owner', query), [EXTERNAL.api]: far('api', query), [EXTERNAL.worker]: far('worker', query), [EXTERNAL.demoPassword]: PASSWORD, ...more });
  for (const query of ['', '?sslmode=disable', '?sslmode=prefer', '?sslmode=no-verify', '?sslmode=allow']) assert.throws(() => externalOf(set(query)), /must be encrypted and the certificate checked/, query);
  assert.throws(() => externalOf(set('?sslmode=require&uselibpqcompat=true')), /uselibpqcompat/); assert.throws(() => externalOf(set('?sslmode=require&host=/tmp')), /names its host a second time/);
  for (const mode of ['require', 'verify-ca', 'verify-full']) {
    const x = externalOf(set(`?sslmode=${mode}&channel_binding=require`))!; assert.equal(x.local, false);
    for (const url of [x.owner, x.api, x.worker]) { assert.match(url, /sslmode=verify-full/); const { ssl } = (new pg.Client({ connectionString: url }) as unknown as { connectionParameters: { ssl: unknown } }).connectionParameters; assert.ok(ssl && (ssl as { rejectUnauthorized?: boolean }).rejectUnauthorized !== false, 'the certificate is checked'); }
    assert.equal(hide(`could not reach ${far('api', `?sslmode=${mode}&channel_binding=require`)} or ${x.api} with pw-api-secret`, x.secrets), 'could not reach [hidden] or [hidden] with [hidden]');
  }
  assert.throws(() => externalOf(set('?sslmode=require', { [EXTERNAL.worker]: far('api', '?sslmode=require') })), /each name a role of its own/);
  assert.throws(() => externalOf(set('?sslmode=require', { [EXTERNAL.worker]: 'postgresql://worker:pw@db.example.invalid/other?sslmode=require' })), /same database/);
  assert.throws(() => externalOf(set('?sslmode=require', { [EXTERNAL.demoPassword]: 'short' })), /at least 12 characters/); assert.throws(() => externalOf(set('?sslmode=require', { [EXTERNAL.api]: 'not an address' })), /is not an address like/);
  for (const bad of [() => externalOf(set('')), () => externalOf(set('?sslmode=require', { [EXTERNAL.api]: 'postgresql://api:pw-api-secret@' }))]) try { bad(); assert.fail('refused'); } catch (e) { assert.doesNotMatch((e as Error).message, /pw-|example\.invalid/, 'a refusal names the variable and never its value'); }
  assert.equal(externalOf(urls)!.local, true); assert.deepEqual(EXTERNAL_NAMES.length, 4);
});

test('a role that is a superuser or may bypass row-level security is refused before anything is written', { timeout: 180_000 }, async () => {
  for (const [role, grant, undo, reason] of [['platform_worker', 'BYPASSRLS', 'NOBYPASSRLS', /role of the worker, in PLATFORM_WORKER_DATABASE_URL, may bypass row-level security/], ['platform_api', 'SUPERUSER', 'NOSUPERUSER', /role of the API, in PLATFORM_API_DATABASE_URL, is a superuser/]] as const) {
    await sql(`ALTER ROLE ${role} ${grant}`); try { await refused({}, reason); } finally { await sql(`ALTER ROLE ${role} ${undo}`); }
  }
  // The owner's own address in place of the API's: the same role twice. And a wrong password, which the database's answer does not repeat.
  await refused({ [EXTERNAL.api]: urls[EXTERNAL.owner] }, /each name a role of its own/);
  await refused({ [EXTERNAL.api]: urls[EXTERNAL.api]!.replace(/:[^:@]+@/, ':a-wrong-password-here@') }, /cannot be used through PLATFORM_API_DATABASE_URL\. It says: password authentication failed/);
  await refused({ PLATFORM_OPEN: '1', ...Object.fromEntries([EXTERNAL.owner, EXTERNAL.api, EXTERNAL.worker].map((n, i) => [n, `postgresql://role${i}:pw-secret-${i}@db.example.invalid/app?sslmode=require`])) }, /PLATFORM_OPEN=1 lets anyone act as any synthetic person[^]*refused/);
  assert.equal(await tables(), 0, 'nothing was written'); assert.ok(!existsSync(folder));
});

test('the commands that work on the database of this computer refuse, and touch nothing', { timeout: 120_000 }, async () => {
  await refused({}, /npm run db:reset deletes the data of the database on this computer, and never touches an external one\. Nothing was done/, ['scripts/reset.ts']);
  await refused({}, /npm run demo tells its story in a database of its own[^]*Nothing was done/, ['scripts/demo/main.ts']);
  assert.ok(!existsSync(join(dir, 'demo')) && !existsSync(folder)); assert.equal(await tables(), 0);
});

test('it comes up against the external database, people sign in, and stopping leaves the database running and nothing else', { timeout: 400_000 }, async () => {
  let p = start();
  try {
    await p.ready();
    assert.deepEqual(await (await fetch(`${base}/health`)).json().then(h => h.status), 'ok');
    const names = (await sql('SELECT name FROM organization')).map(r => r.name); for (const m of MARKETS) assert.ok(names.includes(m.name), m.name); assert.equal(MARKETS.length, 4);
    // Not open: nobody acts as a synthetic person without the password.
    assert.equal((await fetch(`${base}/open/people`)).status, 404);
    const sponsor = MARKETS[0]!.users.find(u => u.role === 'sponsor')!, signIn = (password: string) => fetch(`${base}/session`, { method: 'POST', headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}`, 'idempotency-key': crypto.randomUUID() }, body: JSON.stringify({ email: sponsor.email, password }) });
    assert.equal((await signIn('not-the-password')).status, 401); const cookie = (await signIn(PASSWORD)).headers.get('set-cookie')?.split(';')[0]; assert.ok(cookie, 'the given password signs in');
    // Through the API's own role, held by row-level security: this company's portfolio and nobody else's.
    const mine = await (await fetch(`${base}/initiatives`, { headers: { cookie } })).json(); assert.ok(mine.items.length > 0, 'the company was given its portfolio');
    assert.equal((await sql('SELECT count(DISTINCT tenant_id)::int AS n FROM initiative'))[0].n, 4);
    for (const role of ['platform_api', 'platform_worker']) assert.deepEqual((await sql(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = '${role}'`))[0], { rolsuper: false, rolbypassrls: false });
    assert.match(p.text(), new RegExp(`Password for every synthetic account: the one given in ${EXTERNAL.demoPassword}`)); assert.match(p.text(), /Data is kept in the external database, which is not stopped/);
    assert.equal(running().filter(l => /apps\/(api|worker)\/main\.ts/.test(l)).length, 2, 'the API and the worker run');
  } finally { p.stop(); }
  assert.equal(await p.exited, 0, p.text()); assert.deepEqual(running(), [], 'nothing of the platform is left'); discreet(p.text());
  assert.ok(databaseRuns(), 'the database was not stopped'); assert.ok(await tables() > 20); assert.ok(!existsSync(folder), 'nothing was written to the folder');
  assert.doesNotMatch(p.text(), /job failed|unexpectedly|could not be given/);
  // A second start finds everything there and changes none of it. On this computer it may be opened without signing in, if that is asked for.
  const before = (await sql('SELECT count(*)::int AS n FROM initiative'))[0].n;
  p = start({ PLATFORM_OPEN: '1' });
  try { await p.ready(); assert.ok((await (await fetch(`${base}/open/people`)).json()).items.length > 0); assert.equal((await sql('SELECT count(*)::int AS n FROM initiative'))[0].n, before); } finally { p.stop(); }
  assert.equal(await p.exited, 0, p.text()); assert.deepEqual(running(), []); discreet(p.text()); assert.ok(databaseRuns());
});
