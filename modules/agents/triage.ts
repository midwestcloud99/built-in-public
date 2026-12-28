// Triage of one case, by an agent or by the keyword rules (docs/adr/0008-agent-runs.md). next() is asked again after every step and after an approval,
// and checks everything from the start each time. What it decided before is read from triage_run, never decided twice.
import { z } from 'zod';
import type { Action } from '../../packages/contracts/index.ts';
import { defineChange, PermanentError, type OutsideCall, type SteppedTask, type TaskContext } from '../../packages/module-kit/index.ts';
import type { Tx } from '../../packages/persistence/index.ts';
import { decide, permits, type PolicyResult } from '../../packages/security/policy.ts';
import { askModel, mostTokens } from '../ai-infrastructure/gateway.ts';
import { callsOf, firstModel, grantedModels } from '../ai-infrastructure/usage.ts';
import { readCase } from '../data/cases.ts';
import type { AgentSpecT } from '../governance/contract.ts';
import { findPassages, openPassage, type Reader } from '../knowledge/read.ts';
import { GUIDE, LIMITS, QUEUES, TOOLS, type Answer } from './answers.ts';
import { prompt, readAnswer, triesToInstruct } from './prompt.ts';
import { begin as opening, budgetMicros } from './runner.ts';
import { applyRules } from './rules.ts';

/** `agentVersionId` is the exact version the person saw. If it is replaced or suspended, the run ends. */
export const AgentInput = z.strictObject({ caseId: z.uuid(), agentVersionId: z.uuid() });
export const RulesInput = z.strictObject({ caseId: z.uuid() });
/** The result of a `case_queue_recorded` receipt. */
export const Recorded = z.strictObject({ reference: z.string(), queue: z.enum(QUEUES) });

const lockCase = async (tx: Tx, id: string) => (await tx.query('SELECT lock_case($1) AS revision', [id])).rows[0].revision as string | null;
export const recordQueue = defineChange({
  name: 'record_queue', title: 'Move the case to a queue', action: 'case.record_queue', payload: Recorded,
  revision: (c, caseId) => lockCase(c.tx, caseId),
  apply: async (c, caseId, payload) => {
    // The database looks for the approval once more, by itself.
    if (!(await c.tx.query('SELECT record_case_queue($1,$2,$3) AS done', [c.runId, caseId, payload.queue])).rows[0].done) throw new PermanentError('approval_mismatch');
    return [{ kind: 'case_queue_recorded', result: payload }];
  },
});

type Agent = { status: string; ownerActive: boolean; spec: AgentSpecT };
export const findAgent = async (tx: Tx, id: string) => (await tx.query('SELECT v.status, can_own_agents(a.owner_id) AS "ownerActive", v.spec FROM agent_version v JOIN agent a ON a.id = v.agent_id WHERE v.id = $1', [id])).rows[0] as Agent | undefined;
type Saved = { revision: string | null; outcome: Answer['outcome'] | null; queue: (typeof QUEUES)[number] | null; late: boolean };
const findSaved = async (c: TaskContext) => (await c.tx.query(`SELECT revision, outcome, queue, created_at < clock_timestamp() - interval '${LIMITS.minutes} minutes' AS late FROM triage_run WHERE run_id = $1`, [c.runId])).rows[0] as Saved | undefined;

/** Saves the answer, once. */
async function settle(c: TaskContext, answer: Answer, cited: number[] = []) {
  const { rowCount } = await c.tx.query('UPDATE triage_run SET outcome=$2, queue=$3, question=$4, reason=$5, decided_at=clock_timestamp() WHERE run_id=$1 AND outcome IS NULL',
    [c.runId, answer.outcome, answer.outcome === 'queue' ? answer.queue : null, answer.outcome === 'question' ? answer.question : null, answer.outcome === 'person' ? answer.reason : null]);
  if (!rowCount) throw Error('This run already has an answer');
  if (cited.length) await c.tx.query('UPDATE triage_passage SET cited = true WHERE run_id = $1 AND position = ANY($2)', [c.runId, cited]);
  return answer;
}

export const triage = (calls: Record<string, OutsideCall>, method: 'agent' | 'rules'): SteppedTask => ({
  action: 'case.triage', input: method === 'agent' ? AgentInput : RulesInput, calls, changes: [recordQueue],
  next: async c => {
    const { caseId, agentVersionId } = c.input as { caseId: string; agentVersionId?: string };
    const { halt, role, stopped, policy, who, correlationId, note } = await opening(c, caseId, null, 'case.triage');

    const agent = agentVersionId ? await findAgent(c.tx, agentVersionId) : null;
    if (agent === undefined) return halt('not_found', 'case.triage', agentVersionId);
    // Locked before it is read, so the text and the revision belong together and stay so until this step is saved.
    const revision = await lockCase(c.tx, caseId), found = await readCase(c.tx, caseId), saved = await findSaved(c);
    if (!found) return halt('not_found');
    const mayRead = permits(policy, { role, stopped, action: 'data.read' });
    if (!mayRead.allow) return halt(mayRead.reasonCode, 'data.read');

    const step = agent && { id: caseId, status: agent.status, ownerActive: agent.ownerActive, riskTier: agent.spec.riskTier, maxClassification: agent.spec.maxClassification, classification: found.classification };
    const mayUse = (tool: string, proposes = false): PolicyResult => step ? decide(policy, who, 'tool.call', { ...step, tool, granted: agent!.spec.tools, proposes }) : { allow: true, reasonCode: 'permitted', policyVersion: null };
    /** Notes the first use of a tool. Each is checked at every step, but used once. */
    const used = async (tool: string, action: Action, verdict: PolicyResult) => { if (agent && (await c.tx.query('INSERT INTO triage_step (tenant_id, run_id, tool) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [c.tenantId, c.runId, tool])).rowCount) await note(action, verdict); };
    const begin = (rules: object) => c.tx.query('INSERT INTO triage_run (run_id, tenant_id, case_id, method, agent_version_id, revision, rules) VALUES ($1,$2,$3,$4,$5,$6,$7)', [c.runId, c.tenantId, caseId, method, agentVersionId ?? null, revision, rules]);

    const read = mayUse(TOOLS.read);
    if (found.classification === 'restricted' && !saved && (read.allow || read.reasonCode === 'classification_exceeds_grant')) {
      // The text was never loaded: readCase() leaves it out. The refusal is on record, and a person takes the case.
      if (agent) await note('tool.call', read);
      await begin(applyRules(null)); await settle(c, { outcome: 'person', reason: 'restricted_case' });
      return { receipts: [] };
    }
    if (!read.allow) return halt(read.reasonCode, 'tool.call');
    if (found.classification !== 'internal' || found.summary === null) return halt('classification_exceeds_grant');
    if (found.queue !== 'unsorted') return halt('already_sorted');
    if (saved && saved.revision !== revision) return halt('record_changed');
    const summary = found.summary, rules = applyRules(summary);
    if (!saved) { await begin(rules); await used(TOOLS.read, 'tool.call', read); }

    let answer: Answer | null = saved?.outcome === 'queue' ? { outcome: 'queue', queue: saved.queue! } : null;
    if (!answer && !agent) { const { matched: _, ...plain } = rules; answer = await settle(c, plain); }
    // Known tricks stop here, before any model. For the rest, the model can still only pick one of three answers.
    if (!answer && triesToInstruct(summary)) answer = await settle(c, { outcome: 'person', reason: 'instructions_in_text' });
    if (agent && answer?.outcome !== 'person') {
      const reader: Reader = { tx: c.tx, tenantId: c.tenantId, personId: c.actorId, correlationId, use: 'model' };
      const search = mayUse(TOOLS.search);
      if (!search.allow) return halt(search.reasonCode, 'tool.call');
      if (!(await c.tx.query('SELECT 1 FROM triage_step WHERE run_id = $1 AND tool = $2', [c.runId, TOOLS.search])).rowCount) {
        const passages = new Set<string>();
        for (const question of [GUIDE, summary]) for (const p of (await findPassages(reader, question)).slice(0, LIMITS.proceduresForEach)) passages.add(p.id);
        for (const [i, p] of [...passages].entries()) await c.tx.query('INSERT INTO triage_passage (tenant_id, run_id, position, passage_id) VALUES ($1,$2,$3,$4)', [c.tenantId, c.runId, i + 1, p]);
        await used(TOOLS.search, 'tool.call', search);
      }
      // Being allowed to read a passage earlier is not a lasting permission. It is asked again before the text is sent, and before a proposal that rests on it.
      const shown = [];
      for (const { position, id } of (await c.tx.query('SELECT position, passage_id AS id FROM triage_passage WHERE run_id = $1 ORDER BY position', [c.runId])).rows) {
        const passage = await openPassage(reader, id);
        if (!passage) return halt('source_withdrawn');
        shown.push({ number: position as number, code: passage.code, text: passage.text });
      }
      // A model that is another's fallback is never asked first. With one left there is no choice, and with several the router chooses by the text. If any granted model is gone, the agent is not the one that was tested: it asks nothing more, and what it proposed is not recorded.
      const text = prompt(agent.spec.instructions, summary, shown);
      const granted = agent.spec.models, models = await grantedModels(c.tx, granted, agentVersionId!), { model: first, why } = await firstModel(c.tx, models, { classification: found.classification, text });
      const ask = decide(policy, who, 'model.call', { ...step!, model: first?.grant ?? granted[0] ?? null, granted });
      if (!ask.allow) return halt(ask.reasonCode, 'model.call');
      if (!first || models.length < granted.length) return halt('model_not_approved', 'model.call');
      if (!answer) {
        if (saved?.late) return halt('time_limit');
        if (mostTokens(text) > LIMITS.inputTokens) return halt('input_too_long', 'model.call');
        await c.tx.query('SAVEPOINT ask');
        const asked = await askModel(c, { name: 'triage', action: 'model.call', modelId: first.id, classification: found.classification, text, maxOutputTokens: LIMITS.outputTokens, granted: models.map(m => m.id), ...(why ? { route: why } : {}) });
        if ('next' in asked) {
          // Counted after the gateway reserved this attempt, so it includes the price of the model that will really be used.
          const spent = (await callsOf(c.tx, [c.runId])).reduce((n, x) => n + x.countedMicros, 0);
          if (spent > budgetMicros(agent.spec)) { await c.tx.query('ROLLBACK TO SAVEPOINT ask'); return halt('budget_exhausted', 'model.call'); }
          await used('model', 'model.call', ask);
          return asked.next;
        }
        const { status, reason, answer: said } = asked.result;
        // The gateway has recorded its own refusal. A paused provider is a failure, not a rule.
        if (status === 'refused' && reason !== 'provider_paused') return halt(reason!);
        const parsed = status === 'answered' ? readAnswer(said!, shown.length) : null;
        if (parsed) { const { outcome } = parsed; answer = await settle(c, outcome === 'queue' ? { outcome, queue: parsed.queue } : parsed, outcome === 'queue' ? parsed.procedures : []); }
        else answer = await settle(c, { outcome: 'person', reason: status === 'answered' ? 'answer_not_usable' : 'no_model_answer' });
      }
    }
    // A question or a person ends the run here. Nothing about the case has changed, so there is no receipt.
    if (answer!.outcome !== 'queue') return { receipts: [] };
    const propose = mayUse(TOOLS.propose, true);
    if (!propose.allow) return halt(propose.reasonCode, 'tool.call');
    await used(TOOLS.propose, 'tool.call', propose);
    return recordQueue.propose(caseId, { reference: found.reference, queue: answer!.queue }, { source: summary, agentVersionId });
  },
});
