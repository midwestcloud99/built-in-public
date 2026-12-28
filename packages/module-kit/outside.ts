// How a task calls anything outside the database. The rules and reasons are in docs/adr/0004-outside-calls.md.
import { MAX_CALL_MS } from './limits.ts';
import type { z } from 'zod';

/** Trying again cannot help: the run fails at once with this reason. */
export class PermanentError extends Error { constructor(readonly reason: string, message = reason) { super(message); } }
/** The other side said no, for good, and did nothing. */
export class CallRefused extends Error {}
/** It certainly did not happen, and may work later. */
export class CallNotMade extends Error {}
/** Nothing answered at that address. Only this one request is known not to have happened. */
export class NotConnected extends CallNotMade {}

/** `key` is the same every time this step is sent. `fetch` reaches only the call's origins and already sends the key and the time limit. A `signal` of your own can only end a request sooner. */
export type CallIo = { key: string; signal: AbortSignal; fetch: (url: string, init?: Omit<RequestInit, 'redirect'>) => Promise<Response> };
export type OutsideCall = {
  /** Set by an adapter whose calls the database guards by name. It must be used under this name, everywhere as the same object, and nothing else may use the name or its origins. */
  onlyAs?: string;
  origins: readonly string[];
  timeoutMs: number;
  /** What to do when nobody knows whether it happened. */
  repeat: 'safe' | 'check' | 'never';
  /** Checks what comes back before it is saved. */
  result: z.ZodType<Record<string, unknown>>;
  send: (request: Record<string, unknown>, io: CallIo) => Promise<unknown>;
  /** Needed for `check`. Returns the result if the call with this key happened, or exactly null if it certainly did not. */
  check?: (request: Record<string, unknown>, io: CallIo) => Promise<unknown>;
};
export { MAX_CALL_MS };
export const MAX_RESULT_CHARS = 262_144;
const LOCAL = ['127.0.0.1', '[::1]', 'localhost'];

/** Returns what is wrong with a call's settings, or null. */
export function callProblem(call: OutsideCall): string | null {
  if (!(call.timeoutMs > 0 && call.timeoutMs <= MAX_CALL_MS)) return `needs a time limit of at most ${MAX_CALL_MS} ms`;
  if (call.repeat === 'check' && !call.check) return 'needs check()';
  for (const origin of call.origins) {
    if (!URL.canParse(origin) || new URL(origin).origin !== origin) return `has an origin that is not exact: ${origin}`;
    if (!LOCAL.includes(new URL(origin).hostname)) return `may only reach this machine, not ${origin}`;
  }
  return null;
}
/** One name for this machine, so that another spelling does not get around the guard. */
const sameHost = (origin: string) => origin.replace(/\/\/(localhost|127(\.\d+){3}|\[::1\]|0\.0\.0\.0)(?=:|$)/i, '//localhost');
/** Returns the first call that gets around a guarded adapter, or null. A copy or an imitation of the adapter is another object, so it is refused too. */
export function guardProblem(calls: { where: string; name: string; call: OutsideCall }[]): string | null {
  const guarded = calls.filter(c => c.call.onlyAs !== undefined);
  for (const { where, name, call } of calls) {
    if (call.onlyAs !== undefined) { if (name !== call.onlyAs) return `${where} must be named ${call.onlyAs}`; if (guarded.some(g => g.call.onlyAs === name && g.call !== call)) return `${where} is not the only adapter for ${name}`; continue; }
    const taken = guarded.find(g => g.call.onlyAs === name || g.call.origins.some(o => call.origins.some(p => sameHost(p) === sameHost(o))));
    if (taken) return `${where} uses the name or address of the guarded call ${taken.call.onlyAs}`;
  }
  return null;
}
/** `sent.count` is how many requests may have reached the other side. */
export function callIo(call: OutsideCall, key: string, signal: AbortSignal, sent = { count: 0 }): CallIo {
  return { key, signal, fetch: async (url, init) => {
    if (!call.origins.includes(new URL(url).origin)) throw new PermanentError('destination_not_allowed', `This call may not reach ${new URL(url).origin}`);
    const headers = new Headers(init?.headers); headers.set('idempotency-key', key);
    sent.count++;
    return fetch(url, { ...init, headers, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal, redirect: 'error' }).catch((e: Error & { cause?: { code?: string } }) => {
      if (['ECONNREFUSED', 'ENOTFOUND'].includes(e.cause?.code ?? '')) { sent.count--; throw new NotConnected(`Could not connect to ${new URL(url).origin}`); }
      throw e;
    });
  } };
}
/** The answer as text the database can keep, or null. PostgreSQL refuses NUL and half of a character pair, and an answer nobody can save must not look like a call nobody heard from. */
export function savable(result: OutsideCall['result'], answer: unknown): string | null {
  try {
    const checked = result.safeParse(answer), text = checked.success ? JSON.stringify(checked.data) : '';
    return text && text.length <= MAX_RESULT_CHARS && !/(?<!\\)(?:\\\\)*\\u(?:0000|d[89a-f])/.test(text) ? text : null;
  } catch { return null; }
}
