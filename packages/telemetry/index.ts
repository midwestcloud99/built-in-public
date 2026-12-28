// Structured logs with a fixed set of fields, so payloads and secrets cannot leak in by accident.
import { randomBytes } from 'node:crypto';
type Fields = { correlationId?: string; traceId?: string; tenantId?: string; runId?: string; method?: string; route?: string; status?: number; ms?: number; attempt?: number; reason?: string; error?: string; place?: string; port?: number };
export const log = (service: 'api' | 'worker' | 'local', message: string, fields: Fields = {}) =>
  console.log(JSON.stringify({ at: new Date().toISOString(), service, message, ...fields }));
/** W3C trace-id format, ready for OpenTelemetry export later. */
export const newTraceId = () => randomBytes(16).toString('hex');
