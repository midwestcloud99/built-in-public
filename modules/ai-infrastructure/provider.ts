// The one place that talks to a model provider. It makes one attempt and says how it ended; gateway.ts decides what follows.
import { z } from 'zod';
import { CallNotMade, PermanentError, type CallIo, type OutsideCall } from '../../packages/module-kit/index.ts';

/**
 * Exactly what is sent, and what `outside_call` keeps in full. `text` may be public or internal, never restricted, and nothing here may be
 * a secret. A real provider's key would be read inside send().
 */
export const ModelRequest = z.strictObject({ provider: z.string(), model: z.string(), version: z.string(), text: z.string(), maxOutputTokens: z.int(), timeoutMs: z.int() });
export type ModelRequestT = z.infer<typeof ModelRequest>;
const tokens = z.int().min(0).max(100_000_000), Usage = z.object({ inputTokens: tokens, outputTokens: tokens });
/** PostgreSQL cannot store a NUL character or half of a character pair. Such an answer is unusable, not a mistake of ours: its reservation stays. */
const Answer = z.string().max(200_000).regex(/^[^\u0000\p{Cs}]*$/u);
/** `simulated` must be true, so this adapter cannot pass off a real provider's answer, or the other way round. */
const Reply = z.object({ simulated: z.literal(true), answer: Answer, usage: Usage });
const reason = z.string();
export const Outcome = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('answered'), answer: Answer, usage: Usage }),
  z.object({ outcome: z.literal('declined'), reason }), // The provider said no. Final.
  z.object({ outcome: z.literal('failed'), reason }), // It certainly did not do the work.
  z.object({ outcome: z.literal('unknown'), reason }), // It may have done the work.
]);
type OutcomeT = z.infer<typeof Outcome>;
const LOOKUP_MS = 2000;
export const PROVIDER_ORIGIN = process.env.MODEL_PROVIDER_ORIGIN ?? 'http://127.0.0.1:4799';

/** Gives up after `ms` and closes the connection, so nothing more is sent on it. */
async function within<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const cut = new AbortController(); let timer!: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new TooLate()), ms); }), doing = work(cut.signal);
  doing.catch(() => {});
  try { return await Promise.race([doing, late]); } finally { clearTimeout(timer); cut.abort(); }
}
class TooLate extends Error {}

/**
 * The only answers that mean the work was not done. A real provider's own list must be checked before it is added.
 * Anything else, such as 408, 409, 425, 499 or 503, can come from something in between, or while the work goes on. It stays unknown and counted.
 */
const NOT_DONE: Record<number, OutcomeT> = { 429: { outcome: 'failed', reason: 'provider_busy' }, ...Object.fromEntries([400, 401, 403, 404, 405, 413, 415, 422].map(s => [s, { outcome: 'declined', reason: 'provider_refused' }])) };

const made = new Map<string, { model: OutsideCall }>();
/** Always the same object for the same address, because startup accepts only one adapter under the name. */
export function modelCalls(origin = PROVIDER_ORIGIN): { model: OutsideCall } {
  if (!made.has(origin)) made.set(origin, build(origin));
  return made.get(origin)!;
}
function build(origin: string): { model: OutsideCall } {
  const json = async (r: Response) => ({ status: r.status, body: await r.json().catch(() => null) as unknown });
  function read(status: number, body: unknown): OutcomeT | null {
    if (status !== 200) return NOT_DONE[status] ?? null;
    const reply = Reply.safeParse(body);
    // An answer without a usable count of tokens is not free. Its reservation stays.
    return reply.success ? { outcome: 'answered', answer: reply.data.answer, usage: reply.data.usage } : { outcome: 'unknown', reason: 'result_invalid' };
  }
  /** Asks what became of a request. 'missing' means the provider does not know it yet. A request still on its way looks the same, so it proves nothing. */
  async function lookUp(request: ModelRequestT, io: CallIo): Promise<OutcomeT | 'missing' | 'open'> {
    const { status, body } = await within(LOOKUP_MS, signal => io.fetch(`${origin}/${request.provider}/requests/${io.key}`, { signal }).then(json));
    if (status === 404) return 'missing';
    const found = z.object({ state: z.literal('done'), status: z.int(), body: z.unknown() }).safeParse(body);
    if (status !== 200 || !found.success) return 'open';
    return read(found.data.status, found.data.body) ?? { outcome: 'unknown', reason: 'provider_error' };
  }
  return { model: {
    onlyAs: 'model',
    origins: [origin], timeoutMs: 30_000 + LOOKUP_MS + 1000, repeat: 'check', result: Outcome,
    async send(raw, io) {
      const request = ModelRequest.parse(raw), { provider, timeoutMs, ...body } = request;
      let problem = 'provider_error';
      try {
        const { status, body: answer } = await within(timeoutMs, signal => io.fetch(`${origin}/${provider}/generate`, { signal, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(json));
        const outcome = read(status, answer);
        if (outcome) return outcome;
      } catch (e) {
        if (e instanceof PermanentError) throw e;
        if (e instanceof CallNotMade) return { outcome: 'failed', reason: 'provider_unreachable' };
        problem = e instanceof TooLate ? 'provider_timeout' : 'connection_lost';
      }
      const found = await lookUp(request, io).catch(() => 'open' as const);
      return typeof found === 'string' ? { outcome: 'unknown', reason: problem } : found;
    },
    /** After a worker stopped in the middle of a call. It may have stopped before sending. */
    async check(raw, io) {
      const found = await lookUp(ModelRequest.parse(raw), io).catch(() => 'missing' as const);
      if (found === 'open') throw Error('The provider has not finished this request');
      // Never null, which would say it certainly did not happen. The reservation stays counted, and the gateway may make a new attempt.
      return found === 'missing' ? { outcome: 'unknown', reason: 'interrupted' } : found;
    },
  } };
}
