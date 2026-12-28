// Open mode, for local work only: no sign-in, so the server answers only to its own name.
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { createServer } from '../apps/api/server.ts';
import { NORTHLINE, TENANTS } from '../fixtures/seed.ts';
import { openTestApi } from './support.ts';

let t: Awaited<ReturnType<typeof openTestApi>>;
before(async () => { t = await openTestApi({ api: pool => createServer(pool, undefined, TENANTS) }); });
after(() => t?.close());
const ask = (host: string, method: 'GET' | 'POST' = 'GET', url = '/api/v1/open/people', payload?: object) => t.app.inject({ method, url, headers: { host }, ...(payload ? { payload } : {}) });

test('an open server lists its people and lets one in, when it is asked by its own name', async () => {
  for (const host of ['127.0.0.1:4310', 'localhost:4310', 'localhost', '[::1]:4310']) assert.equal((await ask(host)).statusCode, 200, host);
  const email = NORTHLINE.users.find(u => u.role === 'sponsor')!.email, entered = await ask('127.0.0.1:4310', 'POST', '/api/v1/open/session', { email });
  assert.equal(entered.statusCode, 200); assert.match(String(entered.headers['set-cookie']), /HttpOnly/i);
});

test('a name that only points at this computer is refused, for reading as for entering', async () => {
  const email = NORTHLINE.users.find(u => u.role === 'admin')!.email;
  for (const host of ['attacker.example', 'attacker.example:4310', '127.0.0.1.attacker.example', 'localhost.attacker.example:4310', 'evil-127.0.0.1', '10.0.0.5:4310']) {
    for (const r of [await ask(host), await ask(host, 'POST', '/api/v1/open/session', { email }), await ask(host, 'GET', '/api/v1/session')]) { assert.equal(r.statusCode, 403, host); assert.equal(r.json().error.reason, 'cross_origin'); assert.equal(r.headers['set-cookie'], undefined); }
  }
});
