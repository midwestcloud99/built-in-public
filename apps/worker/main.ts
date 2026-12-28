import { MODULES } from '../../modules/registry.ts';
import { checkModules, collectTasks } from '../../packages/module-kit/index.ts';
import { createPool } from '../../packages/persistence/index.ts';
import { log } from '../../packages/telemetry/index.ts';
import { runWorker } from './worker.ts';

for (const out of [process.stdout, process.stderr]) out.on('error', () => {}); // Nobody may be reading any more. Work in progress is still finished.
const url = process.env.WORKER_DATABASE_URL;
if (!url) throw Error('WORKER_DATABASE_URL is required');
checkModules(MODULES);
const pool = createPool(url), stop = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => stop.abort()); // Not once: a second signal must not end a call that is being saved.
log('worker', 'started');
await runWorker(pool, collectTasks(MODULES), {
  signal: stop.signal, leaseMs: Number(process.env.WORKER_LEASE_MS ?? 30_000),
  // Test hook: die with the run marked running and no effect committed.
  afterStart: () => { if (process.env.WORKER_CRASH_AFTER_START === '1') process.exit(9); },
});
await pool.end();
