// The platform itself: database, simulated model provider, API and worker. scripts/start.ts runs this and stops it.
import type { ChildProcess } from 'node:child_process';
import { openExternal } from './external.ts';
import { EXTERNAL, EXTERNAL_NAMES, externalOf, hide } from './external-config.ts';
import { FOLDER, markOf } from './folder.ts';
import { NotStarted, openStack, stopProcess, waitFor, whyNotStart } from './local.ts';
import { MARKETS } from '../fixtures/markets.ts';
import { seedMarkets, tellMarkets } from '../fixtures/seed-markets.ts';
import { TENANTS } from '../fixtures/seed.ts';
import { checked } from './release-checks.ts';
import { STOP_MS } from '../packages/module-kit/limits.ts';
import { startDouble } from '../modules/ai-infrastructure/double.ts';

// Nobody may be reading any more. That must not end this process before the rest is stopped.
for (const out of [process.stdout, process.stderr]) out.on('error', () => {});
const halt = new AbortController();
let stopping = false, started: { stop: () => Promise<void> } | undefined;
async function stop(code: number) {
  if (stopping) return;
  stopping = true; halt.abort();
  if (started) { await started.stop(); end(code); }
  // Still opening the database: the lines below stop it once it is open. If that takes too long, start.ts stops it.
  setTimeout(() => end(code), 20_000).unref();
}
function end(code: number): never {
  process.removeAllListeners('exit'); // Only the database library listens, to warn that it has not stopped the database. It has.
  process.exit(code);
}
// The database library also listens for these. It would stop the database at once and exit, while the worker is still saving how its call ended.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) { process.removeAllListeners(signal); process.on(signal, () => void stop(0)); }
process.once('disconnect', () => void stop(0));
if (process.connected === false) end(0); // Closed while the lines above were loading, when nobody was listening.

const dbPort = Number(process.env.PLATFORM_DB_PORT ?? 54329), port = Number(process.env.PLATFORM_PORT ?? 4310);
// An external database, if the four variables for it are set. Then no database is started or stopped here, and nothing is written to the folder.
const external = (() => { try { return externalOf(process.env); } catch (e) { console.error(`\n${(e as Error).message}\n`); return end(1); } })();
// Nothing this process starts inherits them. The API and the worker are each given their own address, and nothing else.
for (const name of EXTERNAL_NAMES) delete process.env[name];
// Without signing in, anyone who reaches the portal can act as anyone. That is for a database on this computer only.
const open = external ? process.env.PLATFORM_OPEN === '1' && process.env.PLATFORM_SIGNIN !== '1' : process.env.PLATFORM_SIGNIN !== '1';
const problem = external && open && !external.local ? 'PLATFORM_OPEN=1 lets anyone act as any synthetic person without signing in. With a database on another computer that is refused. Leave it out.' : await whyNotStart(FOLDER, dbPort, port, !!external);
if (problem) console.error(`\n${problem}\n`);
if (stopping || problem) end(stopping ? 0 : 1);
const stack = await (external ? openExternal(external, port, markOf(FOLDER)) : openStack(FOLDER, dbPort, port)).catch(e => { console.error(stopping ? 'Stopped before the database was open.' : e instanceof NotStarted ? `\n${e.message}\n` : e); return end(stopping ? 0 : 1); });
// The four market profiles, as organizations beside the two of the tests.
if (!stopping) await seedMarkets(stack.ownerUrl, stack.demoPassword).catch(e => { if (!external) throw e; console.error(`\nThe market companies could not be written through ${EXTERNAL.owner}. It says: ${hide(String((e as Error).message), external.secrets)}\n`); end(1); });
// Not a real model: a simulated provider in this process, on any free port. Only the worker calls it.
const double = await startDouble(), children: { api?: ChildProcess; worker?: ChildProcess } = {};
started = { stop: async () => {
  await Promise.all([children.api, children.worker].map(c => c && stopProcess(c, 'SIGTERM', STOP_MS)));
  await double.close();
  await stack.stopDb();
} };
if (stopping) { await started.stop(); end(0); }

const startWorker = () => { children.worker = stack.startWorker({ MODEL_PROVIDER_ORIGIN: double.origin }); watch(children.worker); };
let restarts: number[] = [];
// By default nobody has to sign in: the portal opens as one of the synthetic people and offers the others. PLATFORM_SIGNIN=1 brings the sign-in page back.
// With an external database people sign in, unless PLATFORM_OPEN=1 asks otherwise and the database is on this computer.
if (open) process.env.PLATFORM_OPEN = '1'; else delete process.env.PLATFORM_OPEN;
children.api = stack.startApi();
children.api.once('exit', () => { if (!stopping) { console.error('The API stopped unexpectedly.'); void stop(1); } });
// The worker is restarted so one bad job cannot take the portal down. The job itself is dropped after 5 attempts.
const watch = (worker: ChildProcess) => worker.once('exit', () => {
  if (stopping) return;
  // A worker that cannot start fails about once a second; separate bad jobs are much further apart.
  restarts = [...restarts.filter(t => t > Date.now() - 120_000), Date.now()];
  if (restarts.length > 20) { console.error('The worker keeps stopping.'); void stop(1); return; }
  console.error('The worker stopped unexpectedly and is being restarted.');
  setTimeout(() => { if (!stopping) startWorker(); }, 1000);
});
startWorker();
await waitFor('the API', async () => stopping || (await fetch(`${stack.base}/api/v1/health`)).ok);
if (!stopping) await tellMarkets(stack.base, stack.demoPassword, // PLATFORM_RELEASE_CHECKS=0 leaves out the typecheck, build and tests behind each company's release. Then no release is proposed for a company that has none.
  async () => process.env.PLATFORM_RELEASE_CHECKS === '0' ? null : checked(halt.signal)).catch(e => console.error(`The market profiles could not be given their portfolios. ${(e as Error).message}`));
if (!stopping) {
  console.log(`\nEnterprise AI Platform is running at ${stack.base}\nPassword for every synthetic account: ${external ? `the one given in ${EXTERNAL.demoPassword}` : stack.demoPassword}`);
  for (const t of [...MARKETS, ...TENANTS]) console.log(`\n${t.name}\n${t.users.map(u => `  ${u.email}`).join('\n')}`);
  console.log(external ? '\nPress Ctrl+C to stop. Data is kept in the external database, which is not stopped.' : '\nPress Ctrl+C to stop. Data is kept in .local.');
}
