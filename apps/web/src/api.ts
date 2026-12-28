import type { ErrorT } from '../../../packages/contracts/index.ts';
export class RequestError extends Error {
  constructor(readonly status: number, readonly detail: ErrorT['error']) { super(detail.message); }
}
/** True only in the public copy, which is built with VITE_SNAPSHOT=1 and asks no server anything. See snapshot.ts. */
export const SNAPSHOT = typeof __SNAPSHOT__ !== 'undefined' && __SNAPSHOT__;
export async function api<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  if (SNAPSHOT) return (await import('./snapshot.ts')).answer<T>(method, path, body);
  let res: Response;
  try {
    res = await fetch('/api/v1' + path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(method === 'POST' ? { 'idempotency-key': crypto.randomUUID() } : {}) } });
  } catch { throw new RequestError(0, { code: 'offline', reason: 'offline', message: 'The platform cannot be reached. Check that it is running, then try again.', correlationId: '' }); }
  const data = await res.json();
  if (!res.ok) throw new RequestError(res.status, data.error);
  return data;
}
