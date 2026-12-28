// How the API stops while connections are open: at once if nobody waits for an answer, after the answer if somebody does, and never later than the limit.
import assert from 'node:assert/strict';
import { connect, type AddressInfo } from 'node:net';
import test from 'node:test';
import Fastify from 'fastify';
import { closer } from './closing.ts';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms)), LIMIT = 3000;
async function open() {
  const app = Fastify(), close = closer(app, LIMIT); let asked = 0;
  app.get('/slow', async () => { asked++; await sleep(1000); return { text: 'x'.repeat(2_000_000) }; });
  app.get('/large', async () => ({ text: 'x'.repeat(50_000_000) }));
  app.get('/never', () => { asked++; return new Promise(() => {}); });
  app.post('/body', async () => ({}));
  await app.listen({ host: '127.0.0.1', port: 0 });
  /** A connection that stays open for as long as the server lets it. */
  const send = async (text: string) => {
    const c = connect((app.server.address() as AddressInfo).port, '127.0.0.1'); let got = ''; c.on('data', d => { got += d; }); c.on('error', () => {});
    const closed = new Promise<void>(r => c.once('close', () => r())); await new Promise<void>(r => c.once('connect', () => r())); if (text) c.write(text); await sleep(100);
    return { closed, got: () => got };
  };
  const stop = async () => { const start = performance.now(); await close(); return performance.now() - start; };
  return { port: (app.server.address() as AddressInfo).port, send, stop, asked: () => asked };
}
const GET = (path: string) => `GET ${path} HTTP/1.1\r\nHost: x\r\n\r\n`;

test('connections without a request do not delay the stop', { timeout: 20_000 }, async () => {
  const { send, stop } = await open(), all = [await send(''), await send('GET /slow HTTP/1.1\r\nHost: x\r\n')];
  const ms = await stop(); assert.ok(ms < 1000, `${ms} ms`); for (const c of all) { await c.closed; assert.equal(c.got(), ''); }
});
test('an answer in progress is sent in full, and its connection then closes', { timeout: 20_000 }, async () => {
  const { send, stop, asked } = await open(), c = await send(GET('/slow')); assert.equal(asked(), 1);
  const ms = await stop(); await c.closed; assert.ok(ms > 500 && ms < 2500, `${ms} ms`);
  const [head, body] = c.got().split('\r\n\r\n'); assert.match(head!, /^HTTP\/1\.1 200/); assert.equal(JSON.parse(body!).text.length, 2_000_000);
});
test('a large answer that the caller is still receiving is cut off at once', { timeout: 20_000 }, async () => {
  const { port, stop } = await open(), c = connect(port, '127.0.0.1'); let got = 0; c.on('error', () => {}); c.write(GET('/large')); await sleep(500); // Nothing is read yet.
  const closed = new Promise(r => c.once('close', r)), ms = await stop(); c.on('data', d => { got += d.length; }); await closed; assert.ok(ms < 1000, `${ms} ms`); assert.ok(got > 0 && got < 50_000_000, `${got} bytes`);
});
test('a request that does not end is cut off at the limit', { timeout: 20_000 }, async () => {
  const { send, stop } = await open(), all = [await send(GET('/never')), await send('POST /body HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 50\r\n\r\n{')];
  const ms = await stop(); assert.ok(ms > 2000 && ms < 6000, `${ms} ms`); for (const c of all) await c.closed;
});
