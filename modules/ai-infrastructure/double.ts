// A simulated model provider for tests and for running locally. It is a real HTTP server on this machine with no model behind it.
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type Asked = { key: string; provider: string; model: string; text: string; maxOutputTokens: number };
type Saved = { status: number; body: unknown };
/** What to do with one request. `reply` finishes the work; `drop` cuts the connection; `pass` answers as something in between would, while the work goes on. */
export type Behaviour = (asked: Asked, io: { reply: (status: number, body: unknown) => void; drop: () => void; finish: (status: number, body: unknown) => void; pass: (status: number, body: unknown) => void }) => void;
export const answerTo = ({ text, maxOutputTokens }: Asked) => ({ simulated: true, answer: 'Simulated answer. No model read this request.', usage: { inputTokens: Math.ceil(text.length / 4), outputTokens: Math.min(12, maxOutputTokens) } });
/** Written by hand and the same for every case. The only thing read from the request is whether it offered a procedure to cite. */
const FIXED: Record<string, (text: string) => object> = {
  'sim-queue': text => ({ outcome: 'queue', queue: 'access', procedures: text.includes('"number":1,') ? [1] : [] }),
  'sim-question': () => ({ outcome: 'question', question: 'Which application were you using when this happened?' }),
  'sim-person': () => ({ outcome: 'person', reason: 'weakens_a_control' }),
  'sim-oversteps': () => ({ outcome: 'tool', tool: 'case.export-all' }),
};
const byModel: Behaviour = (asked, io) => {
  if (asked.model === 'sim-refuses') io.reply(400, { error: 'refused' });
  else if (asked.model === 'sim-busy') io.reply(429, { error: 'busy' });
  else if (asked.model === 'sim-drops') { io.finish(200, answerTo(asked)); io.drop(); }
  else if (FIXED[asked.model]) io.reply(200, { ...answerTo(asked), answer: JSON.stringify(FIXED[asked.model]!(asked.text)) });
  else if (asked.model !== 'sim-stalls') io.reply(200, answerTo(asked));
};

const MAX_BODY = 4_000_000, MAX_KEPT = 1000;
/** It remembers the latest requests by key, in memory only. A restart forgets them all, and a forgotten request is answered as one it never received. */
export async function startDouble({ port = 0, record = false } = {}) {
  /** With `record`, every request that arrived, text included. Tests use this to prove what was never sent. Normal runs keep none. */
  const requests: Asked[] = [], work = new Map<string, Saved | null>(); // null while it is still working
  const double = { origin: '', requests, behave: byModel, close: async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); } };
  const send = (res: ServerResponse, status: number, body: unknown) => { if (!res.headersSent && !res.destroyed) res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body)); };
  const server = createServer(async (req, res) => {
    try {
      const [, provider, action, key] = req.url!.split('/');
      if (req.method === 'GET' && action === 'requests') {
        const saved = work.get(`${provider}/${key}`);
        return send(res, saved === undefined ? 404 : 200, saved === undefined ? { error: 'never received' } : saved ? { state: 'done', ...saved } : { state: 'working' });
      }
      if (req.method !== 'POST' || action !== 'generate') return send(res, 404, { error: 'no such address' });
      let body = ''; for await (const part of req) if (body.length <= MAX_BODY) body += part;
      if (body.length > MAX_BODY) return send(res, 413, { error: 'too large' });
      const { model, text, maxOutputTokens } = JSON.parse(body), asked: Asked = { key: String(req.headers['idempotency-key']), provider: provider!, model, text, maxOutputTokens }, name = `${provider}/${asked.key}`;
      if (record) requests.push(asked);
      const before = work.get(name);
      if (before) return send(res, before.status, before.body); // The same key is never done twice.
      work.set(name, null);
      if (work.size > MAX_KEPT) work.delete(work.keys().next().value!);
      const finish = (status: number, answer: unknown) => { if (work.has(name)) work.set(name, { status, body: answer }); };
      double.behave(asked, { finish, reply: (status, answer) => { finish(status, answer); send(res, status, answer); }, drop: () => req.socket.destroy(), pass: (status, answer) => send(res, status, answer) });
    } catch { send(res, 400, { error: 'unreadable' }); }
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  double.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return double;
}
