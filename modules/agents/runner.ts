// What the runs of an agent share: how one begins (begin) and how it asks a model, once (askOnce). Each runner keeps its own label and read checks, and saves its own result.
import type { Action } from '../../packages/contracts/index.ts';
import type { Next, Stop, TaskContext } from '../../packages/module-kit/index.ts';
import { activePolicy, holdAccess, recordDecision } from '../../packages/persistence/index.ts';
import { decide, type Facts, type PolicyResult } from '../../packages/security/policy.ts';
import { askModel, mostTokens } from '../ai-infrastructure/gateway.ts';
import { callsOf, firstModel, grantedModels } from '../ai-infrastructure/usage.ts';
import type { AgentSpecT } from '../governance/contract.ts';
import { LIMITS } from './answers.ts';

/** What a run may take from the budget, from its agent's entry. */
export const budgetMicros = (spec: Pick<AgentSpecT, 'budgetCents'>) => spec.budgetCents * 10_000;

/**
 * Who started the run and under which policy, read again at every step. `recordId` is what a stop and a recorded decision are about, unless the stop names another.
 * `saved` says that `savedIn` already holds this run's result, so there is nothing left to do.
 */
export async function begin(c: TaskContext, recordId: string, savedIn: string | null, start: Action = 'run.start') {
  const halt = (stop: string, action: Action = start, about = recordId): Stop => ({ stop, action, recordId: about });
  const { role, stopped } = await holdAccess(c.tx, c.actorId, 'read'), policy = await activePolicy(c.tx), who = { actorId: c.actorId, role, stopped };
  const { rows: [{ correlationId }] } = await c.tx.query('SELECT correlation_id AS "correlationId" FROM run WHERE id = $1', [c.runId]);
  const note = (action: Action, verdict: PolicyResult) => recordDecision(c.tx, { ...verdict, tenantId: c.tenantId, actorId: c.actorId, action, resourceId: recordId, correlationId });
  const done: Next = { receipts: [] }, saved = !!savedIn && !!(await c.tx.query(`SELECT 1 FROM ${savedIn} WHERE run_id = $1`, [c.runId])).rowCount;
  return { halt, role, stopped, policy, who, correlationId: correlationId as string, note, done, saved };
}
export type Opening = Awaited<ReturnType<typeof begin>>;

export type Request = {
  /** Names the request within the run, as in the gateway. */
  name: string;
  /** What the policy is told about the agent and the record. The label, the model and the grants are added here. */
  step: Omit<Facts['model.call'], 'model' | 'granted' | 'classification'>;
  classification: string | null; text: string;
  /** The run's five minutes are over: it asks nothing more. */
  late: boolean | undefined;
  outputTokens: number;
  /** The most characters of the reply that are kept. */
  chars: number;
};
/**
 * One request to a model for an agent's run. `next` is what the task returns now: the call to make, or a stop. Otherwise the request has ended:
 * `said` is the reply, trimmed, or empty, and then `reason` says why: the gateway's own word for a refusal, which the gateway has recorded. A paused provider is no rule, so it counts as no answer.
 * With one model to ask first there is no choice, with several the router chooses by the text, and if any granted model is gone the agent is not the one that was tested.
 */
export async function askOnce(c: Parameters<typeof askModel>[0], { halt, policy, who, note }: Opening, agent: { spec: Pick<AgentSpecT, 'models' | 'budgetCents'> }, agentVersionId: string,
  { name, step, classification, text, late, outputTokens, chars }: Request): Promise<{ next: Next } | { said: string; reason: string }> {
  const granted = agent.spec.models, models = await grantedModels(c.tx, granted, agentVersionId), { model: first, why } = await firstModel(c.tx, models, { classification, text });
  const ask = decide(policy, who, 'model.call', { ...step, classification, model: first?.grant ?? granted[0] ?? null, granted });
  if (!ask.allow) return { next: halt(ask.reasonCode, 'model.call') };
  if (!first || models.length < granted.length) return { next: halt('model_not_approved', 'model.call') };
  const before = (await callsOf(c.tx, [c.runId])).length;
  if (late) return { next: halt('time_limit') };
  if (mostTokens(text) > LIMITS.inputTokens) return { next: halt('input_too_long', 'model.call') };
  await c.tx.query('SAVEPOINT ask');
  const asked = await askModel(c, { name, action: 'model.call', modelId: first.id, classification, text, maxOutputTokens: outputTokens, granted: models.map(m => m.id), ...(why ? { route: why } : {}) });
  if ('next' in asked) {
    // Counted after the gateway reserved this attempt, so it includes the price of the model that will really be used.
    const spent = (await callsOf(c.tx, [c.runId])).reduce((n, x) => n + x.countedMicros, 0);
    if (spent > budgetMicros(agent.spec)) { await c.tx.query('ROLLBACK TO SAVEPOINT ask'); return { next: halt('budget_exhausted', 'model.call') }; }
    // Each step is checked every time and recorded once: before the run's first request.
    if (!before) await note('model.call', ask);
    return asked;
  }
  const { status, reason } = asked.result;
  return { said: status === 'answered' ? String(asked.result.answer ?? '').trim().slice(0, chars) : '', reason: status === 'refused' && reason && reason !== 'provider_paused' ? reason : 'no_model_answer' };
}
