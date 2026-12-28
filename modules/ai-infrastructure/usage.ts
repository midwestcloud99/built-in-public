// What model requests used, for other modules. Use this instead of querying the tables. The transaction limits it to one organization; the caller still checks permission.
import type { Tx } from '../../packages/persistence/index.ts';
import type { CallT } from './contract.ts';
import { candidates, route } from './router.ts';

/** `countedMicros` is what the attempt takes from the budget: what the provider said, or the whole estimate while that is not known. */
export type RunCall = Pick<CallT, 'model' | 'mode' | 'fallbackFor' | 'status' | 'reason' | 'attempt' | 'actualMicros' | 'inputTokens' | 'outputTokens' | 'milliseconds'> & { runId: string; countedMicros: number };
export async function callsOf(tx: Tx, runIds: string[]): Promise<RunCall[]> {
  return (await tx.query(`SELECT c.run_id AS "runId", m.provider || ' ' || m.name || ' ' || m.version AS model, m.mode, CASE WHEN c.model_id <> c.asked_model_id THEN a.provider || ' ' || a.name || ' ' || a.version END AS "fallbackFor", c.status, c.reason, c.attempt,
      c.actual_micros::float8 AS "actualMicros", c.counted_micros::float8 AS "countedMicros", c.input_tokens::float8 AS "inputTokens", c.output_tokens::float8 AS "outputTokens", CASE WHEN c.status <> 'refused' THEN round(extract(epoch FROM c.finished_at - c.created_at) * 1000)::int END AS milliseconds
    FROM model_call c LEFT JOIN ai_model m ON m.id = c.model_id LEFT JOIN ai_model a ON a.id = c.asked_model_id WHERE c.run_id = ANY($1) ORDER BY c.run_id, c.request, c.attempt`, [runIds])).rows;
}
/** The name an agent's grants use for a model: `provider.name.version`. A version with other characters cannot be granted, because grants are plain names. */
export const grantName = (m: { provider: string; name: string; version: string }) => `${m.provider}.${m.name}.${m.version}`;
/** The approved models with these grant names. One approved after this agent version was activated is left out: a grant covers the entry that was approved when it was given, not a later one with the same name. */
export async function grantedModels(tx: Tx, names: readonly string[], agentVersionId: string): Promise<{ id: string; grant: string; fallbackId: string | null }[]> {
  return (await tx.query(`SELECT id, provider || '.' || name || '.' || version AS grant, fallback_id AS "fallbackId" FROM ai_model WHERE status = 'approved' AND provider || '.' || name || '.' || version = ANY($1) AND approved_order < (SELECT activated_order FROM agent_version WHERE id = $2) ORDER BY 2`, [names, agentVersionId])).rows;
}
/** Which of these grant names no longer stand for a model that is approved for this agent version. */
export async function missingModels(tx: Tx, names: readonly string[], agentVersionId: string): Promise<string[]> {
  const found = await grantedModels(tx, names, agentVersionId);
  return names.filter(n => !found.some(m => m.grant === n));
}
/** The same for several agent versions at once, by version: one read, however many there are. */
export async function missingModelsOf(tx: Tx, versions: readonly { id: string; models: readonly string[] }[]): Promise<Map<string, string[]>> {
  const { rows } = versions.length ? await tx.query(`SELECT v.id, m.provider || '.' || m.name || '.' || m.version AS grant FROM agent_version v JOIN ai_model m ON m.status = 'approved' AND m.approved_order < v.activated_order WHERE v.id = ANY($1)`, [versions.map(v => v.id)]) : { rows: [] };
  const found = new Set(rows.map(r => `${r.id} ${r.grant}`));
  return new Map(versions.map(v => [v.id, v.models.filter(n => !found.has(`${v.id} ${n}`))]));
}
/**
 * The model an agent asks first, of those its version was granted. One that is another's fallback is never asked first.
 * With one model left there is nothing to choose, and the request carries no route. With several, the router chooses among them by the text, and `why` is its reason;
 * if none of them may read the text, the first by name is asked, so that the gateway refuses with its own reason.
 */
export async function firstModel<M extends { id: string; fallbackId: string | null }>(tx: Tx, models: readonly M[], ask: { classification: string | null; text: string }): Promise<{ model: M | undefined; why?: string }> {
  const heads = models.filter(m => !models.some(o => o.fallbackId === m.id));
  if (heads.length < 2) return { model: heads[0] };
  const chosen = route(await candidates(tx, heads.map(m => m.id)), ask, undefined, true);
  return chosen ? { model: heads.find(m => m.id === chosen.modelId), why: chosen.why } : { model: heads[0] };
}
