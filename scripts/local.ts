// Local stack: a real PostgreSQL server in a folder, plus the API and worker as separate processes.
import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { migrate } from '../packages/persistence/index.ts';
import { seed } from '../fixtures/seed.ts';
import { forgetStart, markOf, noteStart, numberOf, unfinishedFile, whatIsUnfinished, whatRuns, whyLocked, whyNotFolder } from './folder.ts';

/** Says all there is to say, in plain words. */
export class NotStarted extends Error {}
export const ROOT = fileURLToPath(new URL('..', import.meta.url));
type Secrets = { owner: string; api: string; worker: string; demoPassword: string };

/** Why the platform cannot start here, in words for the person starting it, or null. It only looks, and stops nothing. */
export async function whyNotStart(dir: string, dbPort: number, apiPort: number, /** With an external database, no database is started here: its folder and its port do not matter. */ external = false): Promise<string | null> {
  const found = whyNotFolder(dir) ?? whatRuns(dir) ?? (external ? null : whatIsUnfinished(dir) ?? whyLocked(dir));
  if (found) return found;
  for (const [port, name, variable] of ([[apiPort, 'the portal', 'PLATFORM_PORT'], [dbPort, 'the database', 'PLATFORM_DB_PORT']] as const).slice(0, external ? 1 : 2)) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) return `${variable} must be a whole number from 1 to 65535.`;
    const code = await new Promise<string | null>(r => { const s = createServer().once('error', (e: NodeJS.ErrnoException) => r(e.code ?? e.message)).listen(port, '127.0.0.1', () => s.close(() => r(null))); });
    if (code) return `Port ${port}, for ${name}, ${code === 'EADDRINUSE' ? 'is in use by another program' : `cannot be used (${code})`}.\nStop that program, or choose another port: ${variable}=${port < 65535 ? port + 1 : port - 1} npm start`;
  }
  return null;
}

/** Stops a database within about 25 seconds. The library waits for ever, and a damaged database never finishes an orderly stop. A good one that is ended at once repairs itself at the next start. */
async function stopDatabase(db: EmbeddedPostgres) {
  const library = db as unknown as { process?: ChildProcess }, p = library.process; if (!p) return;
  const over = () => p.exitCode !== null || p.signalCode !== null, wait = async (seconds: number) => { for (const end = performance.now() + seconds * 1000; !over() && performance.now() < end;) await new Promise(r => setTimeout(r, 25)); return over(); };
  for (const [signal, seconds] of [['SIGINT', 15], ['SIGQUIT', 8], ['SIGKILL', 2]] as const) { if (over()) break; p.kill(signal); if (await wait(seconds)) break; }
  delete library.process; // Or the library would wait for it again when this program ends.
}

export async function openStack(dir: string, dbPort: number, apiPort: number) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'env.json');
  const secret = () => randomBytes(18).toString('hex');
  if (!existsSync(file)) writeFileSync(file, JSON.stringify({ owner: secret(), api: secret(), worker: secret(), demoPassword: secret().slice(0, 12) } satisfies Secrets, null, 2), { mode: 0o600 });
  const s: Secrets = JSON.parse(readFileSync(file, 'utf8'));
  const data = join(dir, 'pgdata');
  const url = (user: string, password: string, db = 'platform') => `postgresql://${user}:${password}@127.0.0.1:${dbPort}/${db}`;
  const ownerUrl = url('platform_owner', s.owner);
  // The last words of the database, and its last fatal ones, for when it does not start. Such a line names a file, a port or a login, never a password or data.
  let said = '', fatal = '';
  const hear = (m: unknown) => { said = String(m); fatal = said.match(/(?:FATAL|PANIC): (?! *the database system is ).*/g)?.at(-1) ?? fatal; }; // Not "is starting up" or "is in recovery mode": those are no reasons.
  const make = () => new EmbeddedPostgres({ databaseDir: data, user: 'platform_owner', password: s.owner, port: dbPort, persistent: true, authMethod: 'scram-sha-256', postgresFlags: ['-c', 'listen_addresses=127.0.0.1', '-c', `cluster_name=${markOf(dir)}`], initdbFlags: [`--set=cluster_name=${markOf(dir)}`], onLog: hear, onError: () => {} });
  let db = make();
  // Before the first file of the database, so that one whose start is cut short is known to be from here. A start that PostgreSQL refuses, because another one is running, must not change what that one wrote.
  const putBack = existsSync(join(data, 'postmaster.pid')) ? forgetStart(dir) : (noteStart(dir), () => {});
  if (!existsSync(join(data, 'PG_VERSION'))) {
    // On the disk before the first file of the database, and gone from it before the first data, also if the power fails.
    const saved = () => { const f = openSync(dir, 'r'); try { fsyncSync(f); } finally { closeSync(f); } };
    mkdirSync(data, { recursive: true, mode: 0o700 }); writeFileSync(unfinishedFile(dir), numberOf(data)); saved(); await db.initialise().catch(e => { throw new NotStarted(`The database could not be set up. ${(e as Error).message}`); }); rmSync(unfinishedFile(dir)); saved();
  }
  // PostgreSQL's own reason. The library has one only if it does not even try, as for root.
  const start = async () => { let timer; try { await Promise.race([db.start(), new Promise((_, no) => { timer = setTimeout(no, 120_000); })]); } catch (e) { await stopDatabase(db); throw new NotStarted(`The database did not start. ${fatal || said.trim() || (e as Error | undefined)?.message || 'It gave no reason.'}\nThe data is kept.`); } finally { clearTimeout(timer); } };
  await start().catch(e => { putBack(); throw e; }); noteStart(dir);
  const migrated = await (async () => {
    const admin = new pg.Client({ connectionString: url('platform_owner', s.owner, 'postgres'), connectionTimeoutMillis: 20_000 });
    try {
      await admin.connect();
      for (const [role, password] of [['platform_api', s.api], ['platform_worker', s.worker]] as const) {
        const exists = (await admin.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])).rowCount;
        await admin.query(`${exists ? 'ALTER' : 'CREATE'} ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD ${admin.escapeLiteral(password)}`);
      }
      if (!(await admin.query("SELECT 1 FROM pg_database WHERE datname='platform'")).rowCount) await admin.query('CREATE DATABASE platform');
    } finally { await admin.end(); }
    const done = await migrate(ownerUrl);
    await seed(ownerUrl, s.demoPassword);
    rmSync(unfinishedFile(dir), { force: true }); return done; // A file about another database that was here before.
  })().catch(async e => {
    await new Promise(r => setTimeout(r, 300)); // Its own words come another way, a moment later.
    console.error(`The database cannot be used: ${(e as Error).message}${fatal && `\nIt says: ${fatal}`}\nStopping it. This can take half a minute.`); await stopDatabase(db); throw e;
  }); // Nothing is left running after a failed start.

  const child = (entry: string, env: Record<string, string>) => startService(entry, markOf(dir), env);
  return {
    ownerUrl, apiUrl: url('platform_api', s.api), workerUrl: url('platform_worker', s.worker),
    demoPassword: s.demoPassword, base: `http://127.0.0.1:${apiPort}`, migrated,
    // Each process receives only its own database credential.
    startApi: () => child('apps/api/main.ts', { API_DATABASE_URL: url('platform_api', s.api), PLATFORM_PORT: String(apiPort), ...(process.env.PLATFORM_OPEN ? { PLATFORM_OPEN: process.env.PLATFORM_OPEN } : {}), ...(process.env.PLATFORM_WEB ? { PLATFORM_WEB: process.env.PLATFORM_WEB } : {}) }),
    startWorker: (env: Record<string, string> = {}) => child('apps/worker/main.ts', { WORKER_DATABASE_URL: url('platform_worker', s.worker), ...env }),
    restartDb: async () => { await stopDatabase(db); db = make(); await start(); },
    stopDb: () => stopDatabase(db),
  };
}

/** The API or the worker, as a process of its own that is given nothing from this one's environment but what is named here. The mark says whose it is. */
export const startService = (entry: string, mark: string, env: Record<string, string>): ChildProcess =>
  spawn(process.execPath, ['--import', 'tsx', join(ROOT, entry), mark], { cwd: ROOT, env: { PATH: process.env.PATH, ...env }, stdio: 'inherit' });

export async function waitFor<T>(what: string, check: () => Promise<T | null | undefined | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check().catch(() => null);
    if (value) return value;
    await new Promise(r => setTimeout(r, 100));
  }
  throw Error(`Timed out waiting for ${what}`);
}
/** With `limitMs` it is killed if it has not ended by then. */
export async function stopProcess(p: ChildProcess, signal: NodeJS.Signals = 'SIGTERM', limitMs?: number) {
  if (p.exitCode !== null || p.signalCode !== null) return;
  const done = new Promise(r => p.once('exit', r));
  p.kill(signal);
  const limit = limitMs && setTimeout(() => p.kill('SIGKILL'), limitMs); await done; if (limit) clearTimeout(limit);
}
