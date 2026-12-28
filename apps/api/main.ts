import { createPool } from '../../packages/persistence/index.ts';
import { log } from '../../packages/telemetry/index.ts';
import { closer } from './closing.ts';
import { createServer } from './server.ts';
import { MARKETS } from '../../fixtures/markets.ts';
import { TENANTS } from '../../fixtures/seed.ts';

for (const out of [process.stdout, process.stderr]) out.on('error', () => {}); // Nobody may be reading any more. Work in progress is still finished.
const url = process.env.API_DATABASE_URL, port = Number(process.env.PLATFORM_PORT ?? 4310);
if (!url) throw Error('API_DATABASE_URL is required');
const pool = createPool(url);
// PLATFORM_OPEN=1 is set by scripts/stack.ts for local work. Nothing else sets it, and the server listens on this computer only.
const app = await createServer(pool, undefined, process.env.PLATFORM_OPEN === '1' ? [...MARKETS, ...TENANTS] : undefined);
const close = closer(app);
await app.listen({ host: '127.0.0.1', port });
log('api', 'listening', { port });
// Schedules are looked at every 15 seconds. A failure is logged and the next look happens anyway.
const clock = setInterval(() => void app.tick().catch(e => log('api', 'tick failed', { error: String(e) })), 15_000);
let closing: Promise<void> | undefined;
const stop = async () => {
  setTimeout(() => process.exit(0), 10_000).unref(); // Work whose connection was cut off may still hold the database. What it has not committed is undone.
  clearInterval(clock); await close(); await pool.end(); process.exit(0);
};
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void (closing ??= stop()));
