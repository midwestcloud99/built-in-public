// A private database and the real API, in this process, for module tests.
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import { createServer as createApi } from '../apps/api/server.ts';
import { NORTHLINE } from '../fixtures/seed.ts';
import { createPool } from '../packages/persistence/index.ts';
import { openStack } from '../scripts/local.ts';

/** `api` can be replaced, for the test of what happens when it fails. */
export async function openTestApi({ api = createApi as (pool: pg.Pool) => ReturnType<typeof createApi> } = {}) {
  const port = await new Promise<number>(r => { const s = createServer().listen(0, '127.0.0.1', () => { const a = s.address() as { port: number }; s.close(() => r(a.port)); }); });
  const dir = mkdtempSync(join(tmpdir(), 'platform-module-'));
  const opened: (() => Promise<unknown> | void)[] = [() => rmSync(dir, { recursive: true, force: true })];
  /** The last opened first. The rest is closed even if one of them cannot be. */
  const close = async () => { let failed: unknown; for (const end of opened.splice(0).reverse()) try { await end(); } catch (e) { failed ??= e; } if (failed) throw failed; };
  const pooled = (url: string) => { const p = createPool(url); opened.push(() => p.end()); return p; };
  // The caller has nothing to close until this returns, so a failure before that is cleaned up here. Otherwise the database would keep the test file running for ever.
  const { stack, owner, pool, workerPool, app } = await (async () => {
    const stack = await openStack(dir, port, 1); opened.push(stack.stopDb);
    const owner = pooled(stack.ownerUrl), pool = pooled(stack.apiUrl), workerPool = pooled(stack.workerUrl), app = await api(pool); opened.push(() => app.close());
    return { stack, owner, pool, workerPool, app };
  })().catch(async e => { await close().catch(() => {}); throw e; });
  let n = 0;
  const call = async (cookie: string, method: 'GET' | 'POST', url: string, payload?: object, key = `module-test-${++n}`) => {
    const r = await app.inject({ method, url: `/api/v1${url}`, payload, headers: { cookie, ...(method === 'POST' ? { 'idempotency-key': key } : {}) } });
    return { status: r.statusCode, body: r.json(), reason: r.json().error?.reason as string | undefined, correlationId: r.headers['x-correlation-id'], cookie: String(r.headers['set-cookie'] ?? '').split(';')[0]! };
  };
  const login = (email: string, password = stack.demoPassword) => call('', 'POST', '/session', { email, password });
  return {
    owner, pool, workerPool, app, call, login,
    as: async (role: string, org = NORTHLINE) => (await login(org.users.find(u => u.role === role)!.email)).cookie,
    close,
  };
}
