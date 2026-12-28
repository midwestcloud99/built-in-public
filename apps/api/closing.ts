// Stops the API without waiting for ever. Node alone waits for every connection that has not finished a request, also one that never sent any, as browsers open in advance. While it closes, its own time limits no longer run.
import type { Socket } from 'node:net';
import type { FastifyInstance } from 'fastify';

/** Call this before the app listens. The result stops it: connections without a request close at once, and each other one once the app has written its answer. A small answer has then arrived or still does. A large one that the caller is still receiving is cut off there and then, without waiting for `limitMs`, and the caller sees an error. After `limitMs` the rest is cut off. */
export function closer(app: FastifyInstance, limitMs = 5000) {
  /** Each open connection, and how many of its requests are not answered yet. One that is still sending the first lines of a request has none. */
  const open = new Map<Socket, number>(); let closing: Promise<void> | undefined;
  const release = (s: Socket) => { if (closing && !open.get(s)) s.end(() => s.destroy()); }; // Node may have closed it already: app.close() cuts off a connection whose answer is written but not yet received.
  app.server.on('connection', s => { open.set(s, 0); s.once('close', () => open.delete(s)); release(s); });
  app.server.prependListener('request', ({ socket }, res) => {
    open.set(socket, (open.get(socket) ?? 0) + 1);
    res.once('close', () => { if (open.has(socket)) { open.set(socket, open.get(socket)! - 1); release(socket); } });
  });
  return () => closing ??= (async () => {
    const limit = setTimeout(() => { for (const s of open.keys()) s.destroy(); }, limitMs), closed = app.close();
    await null; // From here on `closing` is set, which release() looks at.
    for (const s of [...open.keys()]) release(s);
    try { await closed; } finally { clearTimeout(limit); }
  })();
}
