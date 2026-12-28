// The only way to a model. A task calls askModel() from its next(), and either gets the call to make now or how the request ended.
import { createHash } from 'node:crypto';
import type { Action } from '../../packages/contracts/index.ts';
import { PermanentError, type Next, type TaskContext } from '../../packages/module-kit/index.ts';
import { activePolicy, recordDecision, type Tx } from '../../packages/persistence/index.ts';
import { LEVELS, LOCATIONS } from './catalog.ts';
import { inspect, touched } from './inspection.ts';
import type { ModelRequestT } from './provider.ts';
export { modelCalls } from './provider.ts';

/** Attempts on one model before the fallback, or the end. */
const TRIES = 2;
/** Attempts that our own worker cut short. They do not use up a try. Each one also uses up one of the job's five starts, which is what limits them. */
const CUT_SHORT = ['not_sent', 'interrupted'];
export type Ask = {
  /** Names this request within the run. Asking again with the same name goes on with that request: the model and text it started with are kept. */
  name: string;
  /** The permission the task runs under, named in the record of a refusal. */
  action: Action;
  /** Null when a router found no model that may read a text with this label. The request is still recorded, as refused for that reason. */
  modelId: string | null;
  /** Of `text`, read from the database by the caller. Null means it is not known, which refuses. */
  classification: string | null;
  text: string; maxOutputTokens?: number;
  /** For an agent: the models its active version may use. It limits the fallback too. */
  granted?: readonly string[];
  /** Why the router chose this model. Kept with the first attempt. */
  route?: string;
};
export type ModelResult = {
  /** refused: by this gateway. declined: by the provider. failed: the provider did not do it. unknown: nobody knows. */
  status: 'answered' | 'refused' | 'declined' | 'failed' | 'unknown'; reason: string | null; answer: string | null; modelId: string | null; simulated: boolean; attempts: number;
};
export type Asked = { next: Extract<Next, { step: string }> } | { result: ModelResult };

export type ModelRow = { id: string; provider: string; name: string; version: string; mode: string; status: string; location: string; maxClassification: string; maxInputTokens: number; maxOutputTokens: number; timeoutMs: number; fallbackId: string | null };
const findModel = async (tx: Tx, id: string | null): Promise<ModelRow | undefined> => id === null ? undefined : (await tx.query(`SELECT id, provider, name, version, mode, status, location, max_classification AS "maxClassification", max_input_tokens AS "maxInputTokens",
  max_output_tokens AS "maxOutputTokens", timeout_ms AS "timeoutMs", fallback_id AS "fallbackId" FROM ai_model WHERE id = $1`, [id])).rows[0];
/** The most tokens a text can be, whatever the tokenizer: one for each byte, and a few around it. */
export const mostTokens = (text: string) => Buffer.byteLength(text) + 16;
/** Tells the database which text a reservation is for. */
export const textHash = (text: string) => createHash('sha256').update(text).digest('hex');
/** The rule of governance control MO-03: the same place as the original, or this machine. */
export const widerThan = (from: string, to: string) => to !== 'local' && to !== from;

/** The first rule a request breaks, or null. The rate and the budget come after these, in reserve_model_call(), because they must be decided one at a time. */
export function problemWith(model: Omit<ModelRow, 'id' | 'mode'> | undefined, ask: Pick<Ask, 'classification' | 'text'>, original: { location: string } | null): string | null {
  if (model?.status !== 'approved' || !(LOCATIONS as readonly string[]).includes(model.location)) return 'model_not_approved';
  if (original && widerThan(original.location, model.location)) return 'fallback_wider_than_original';
  const level = LEVELS.indexOf(ask.classification as (typeof LEVELS)[number]);
  if (level < 0) return 'classification_unknown';
  if (ask.classification === 'restricted' || level > LEVELS.indexOf(model.maxClassification as (typeof LEVELS)[number])) return 'classification_exceeds_grant';
  return mostTokens(ask.text) > model.maxInputTokens ? 'input_too_long' : null;
}

type Row = { attempt: number; step: string; status: 'reserved' | ModelResult['status']; reason: string | null; model_id: string | null; asked_model_id: string | null };
/**
 * Return `next` from the task to make the call. A refusal comes back as a result: save it in a receipt, because throwing would undo its record.
 * Spread modelCalls() into the task's `calls`.
 */
export async function askModel(c: TaskContext & { results: Record<string, Record<string, unknown>> }, ask: Ask): Promise<Asked> {
  const rows: Row[] = (await c.tx.query('SELECT attempt, step, status, reason, model_id, asked_model_id FROM model_call WHERE run_id = $1 AND request = $2 ORDER BY attempt', [c.runId, ask.name])).rows;
  const original = await findModel(c.tx, rows[0] ? rows[0].asked_model_id : ask.modelId);
  const first = rows.length ? (await c.tx.query("SELECT o.request->>'text' AS text, m.classification FROM model_call m JOIN outside_call o ON o.run_id = m.run_id AND o.step = m.step WHERE m.run_id = $1 AND m.request = $2 ORDER BY m.attempt LIMIT 1", [c.runId, ask.name])).rows[0] as { text: string; classification: string } | undefined : undefined;
  const text = first?.text ?? ask.text;
  // The text itself is inspected last: a model that may not be used, or a label that is too high, is the first thing to say.
  const found = await inspect(c.tx, text);
  const away = (model: ModelRow | undefined) => model && original && model.id !== original.id ? original : null;
  /** The kept text must be allowed under its label then and its label now. */
  const check = (model: ModelRow | undefined) => ask.granted && !(model && ask.granted.includes(model.id)) ? 'model_not_granted' : !model && !rows.length && ask.modelId === null ? 'no_model_for_label' : problemWith(model, { classification: ask.classification, text }, away(model)) ?? (first ? problemWith(model, { classification: first.classification, text }, away(model)) : null) ?? found?.reason ?? null;
  const call = (step: string, model: ModelRow): Asked => ({ next: { step, call: 'model', request: {
    provider: model.provider, model: model.name, version: model.version, text, maxOutputTokens: Math.min(ask.maxOutputTokens ?? model.maxOutputTokens, model.maxOutputTokens), timeoutMs: model.timeoutMs } satisfies ModelRequestT } });

  for (;;) {
    const last = rows.at(-1), used = last && await findModel(c.tx, last.model_id);
    // The worker finds out how an interrupted call ended before it asks again, and that settles the reservation.
    if (last?.status === 'reserved') throw new PermanentError('task_faulty');
    const paused = last?.reason === 'provider_paused';
    let model = original;
    if (last) {
      // Only a failure is worth another attempt. A refusal, here or by the provider, is final.
      const again = last.status === 'failed' || last.status === 'unknown';
      if (again && rows.filter(r => r.model_id === last.model_id && r.status !== 'refused' && !CUT_SHORT.includes(r.reason ?? '')).length < TRIES) model = used;
      else if ((again || paused) && last.model_id === original?.id && original?.fallbackId) model = await findModel(c.tx, original.fallbackId);
      else return { result: { status: last.status, reason: last.reason, modelId: last.model_id, simulated: used?.mode !== 'live', attempts: rows.filter(r => r.status !== 'refused').length, answer: last.status === 'answered' ? String(c.results[last.step]?.answer) : null } };
    }
    // A fallback stands in for the original, so it is used only while the original itself would still be allowed.
    if (model?.id !== original?.id && check(original)) model = original;
    const attempt = (last?.attempt ?? 0) + 1, problem = check(model);
    const { rows: [{ answer }] } = await c.tx.query('SELECT reserve_model_call($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS answer', [c.runId, ask.name, attempt, model?.id ?? null, original?.id ?? null, ask.classification,
      mostTokens(text), model ? Math.min(ask.maxOutputTokens ?? model.maxOutputTokens, model.maxOutputTokens) : 0, problem, problem ? null : textHash(text)]);
    if (ask.route && attempt === 1) await c.tx.query('UPDATE model_call SET route = $3 WHERE run_id = $1 AND request = $2 AND attempt = 1', [c.runId, ask.name, ask.route.slice(0, 200)]);
    if (answer === 'permitted') return call(`${ask.name}_${attempt}`, model!);
    // A paused provider is a failure, not a rule, so it is not a policy decision and the fallback may still be tried.
    if (answer !== 'provider_paused') {
      const { rows: [run] } = await c.tx.query('SELECT correlation_id FROM run WHERE id = $1', [c.runId]);
      await recordDecision(c.tx, { tenantId: c.tenantId, actorId: c.actorId, action: ask.action, resourceId: model?.id ?? null, allow: false, reasonCode: answer, policyVersion: (await activePolicy(c.tx))?.version ?? null, correlationId: run.correlation_id });
    }
    if (found?.tokenId && answer === found.reason) await touched(c.tx, found.tokenId);
    rows.push({ attempt, step: `${ask.name}_${attempt}`, status: 'refused', reason: answer, model_id: model?.id ?? null, asked_model_id: original?.id ?? null });
  }
}
