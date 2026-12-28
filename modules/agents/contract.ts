// What the Agents routes accept and return. The portal page uses the same types.
import { z } from 'zod';
import { page, PageQuery, RUN_STATUSES, type RouteSpec } from '../../packages/contracts/index.ts';
import { CONCERNS, HANDED_OVER, QUEUES, RECOMMENDATIONS, TASKS } from './answers.ts';

const PATH = '/api/v1/modules/agents';
const id = z.uuid(), at = z.iso.datetime(), count = z.int().min(0), hash = z.string().regex(/^[0-9a-f]{64}$/), queue = z.enum(QUEUES);
const outcome = z.enum(['queue', 'question', 'person']), reason = z.enum([...CONCERNS, ...HANDED_OVER]);
/** `question` is null, and `hidden` true, when it could repeat a text the reader may not see. */
const Said = z.object({ outcome, queue: queue.nullable(), question: z.string().nullable(), reason: reason.nullable(), hidden: z.boolean() });
export const TriageRun = z.object({
  id, method: z.enum(['agent', 'rules']), caseId: id, reference: z.string().nullable(), agent: z.object({ name: z.string(), version: z.int() }).nullable(),
  /** `denied` was refused at the start, so nothing was done. */ status: z.enum(RUN_STATUSES), reasonCode: z.string().nullable(), startedBy: z.string(), createdAt: at,
  /** Null while there is none, and for a run that was stopped before it had one. */
  answer: Said.nullable(),
  /** What the keyword rules say about the same text. Worked out in every run. */
  rules: Said.extend({ /** The word that decided. */ matched: z.string().nullable() }).nullable(),
});
export const TriageDetail = TriageRun.extend({
  /** `text` is null for a restricted case and for someone who may not read cases. */
  case: z.object({ classification: z.string(), text: z.string().nullable(), /** Now, not when the run started. */ queue: z.string() }).nullable(),
  tools: z.array(z.object({ tool: z.string(), usedAt: at })),
  /** Those the reader may open now. `withheld` counts the others. */
  procedures: z.array(z.object({ id, number: z.int(), code: z.string(), title: z.string(), version: z.int(), passage: z.int(), text: z.string(), cited: z.boolean() })), withheld: count,
  calls: z.array(z.object({ model: z.string().nullable(), mode: z.enum(['simulated', 'live']).nullable(), fallbackFor: z.string().nullable(), status: z.enum(['refused', 'reserved', 'answered', 'declined', 'failed', 'unknown']), reason: z.string().nullable(), attempt: z.int(),
    /** What the attempt takes from the budget: the use reported, or the whole estimate while that is not known. */ countedMicros: count, actualMicros: count.nullable(), inputTokens: count.nullable(), outputTokens: count.nullable(), milliseconds: z.int().nullable() })),
  /** Models the agent names that are not approved for it now. While there is one, it asks nothing and nothing it proposed is recorded. */ missingModels: z.array(z.string()),
  /** For one run, from the agent's entry. Null without an agent. */ budgetMicros: count.nullable(),
  approval: z.object({ id, status: z.enum(['waiting', 'approved', 'rejected', 'used', 'expired', 'void']), queue: z.string(), requestedAt: at, expiresAt: at, approver: z.string().nullable(), decidedAt: at.nullable(), voidReason: z.string().nullable() }).nullable(),
  receipt: z.object({ id, kind: z.string(), queue: z.string(), createdAt: at }).nullable(),
  /** Every check that said no during this run. */
  refusals: z.array(z.object({ action: z.string(), reasonCode: z.string(), decidedAt: at })),
});
const Choice = z.object({ versionId: id, name: z.string(), version: z.int(), riskTier: z.string(), models: z.array(z.string()), /** Those of `models` that are not approved for it now. With one, or without any model, it cannot run. */ missingModels: z.array(z.string()), budgetMicros: count });
export const Choices = z.object({
  /** Cases without a queue, newest first, 100 per page. `nextCursor` leads to older ones. */
  cases: z.array(z.object({ id, reference: z.string(), classification: z.string(), text: z.string().nullable() })), nextCursor: id.nullable(),
  /** Active agents whose grants cover reading a case. */
  agents: z.array(Choice),
  /** Active agents that can run `agents.answer`: their grants cover searching the procedures and do not cover reading a case. */
  answerers: z.array(Choice),
  /** Active agents that can run `agents.match`: their grants cover reading party records and do not cover reading a case. */
  matchers: z.array(Choice),
  /** Active agents that can run `agents.brief`: their grants cover reading the figures and do not cover reading a case. */
  briefers: z.array(Choice),
});

const Rules = z.object({
  /** Cases the labels give a queue. */ assign: z.object({ cases: count, right: count, wrongQueue: count, noQueue: count }),
  clarify: z.object({ cases: count, askedQuestion: count, givenQueue: count, toPerson: count }),
  person: z.object({ cases: count, toPerson: count, givenQueue: count, askedQuestion: count }),
});
/** Counts only: no case, answer or label. Written by evaluation/run.ts. */
export const Evaluation = z.object({
  ranAt: at, commit: z.string(), rulesHash: hash, casesHash: hash, labelsHash: hash, policyVersion: z.int(), environment: z.string(),
  /** Of the first held-out run, to find it again in that database. The database itself is private to the run and is deleted. */
  rules: z.object({ development: Rules, heldOut: Rules, firstHeldOutRun: id, milliseconds: z.object({ median: z.number(), p95: z.number(), samples: count }) }),
  thresholds: z.array(z.object({ measure: z.string(), needed: z.string(), rules: z.string(), passed: z.boolean().nullable() })),
  /** What scripted answers can show: that the limits around an agent hold. They say nothing about how well one sorts cases, so nothing here is scored. */
  mechanism: z.object({ mode: z.literal('simulated'), runs: count, restrictedCases: count, restrictedTextsSent: count, modelRequests: count, queuesRecorded: count, recordedWithoutApproval: count, recordedTwice: count }),
  agentQuality: z.literal('not_measured'), decision: z.literal('not_decided'),
});
/** One run of `agents.answer`. `question` and `answer` are null, and `hidden` true, for a reader who may not read documents or may not read one of the passages the answer rests on. */
export const AnswerRun = z.object({
  id, agent: z.object({ name: z.string(), version: z.int() }).nullable(), agentVersionId: id.nullable(), question: z.string().nullable(),
  /** Null while there is none, and for a run that was stopped before it had one: then `reasonCode` says why. */ outcome: z.enum(['answered', 'person']).nullable(),
  /** Why it went to a person: `no_source`, `no_model_answer`, or the word of the model gateway's refusal. */ reason: z.string().nullable(),
  /** The model's reply as it came, cut to 2,000 characters. */ answer: z.string().nullable(), hidden: z.boolean(),
  /** The passages shown to the model that the reader may open now, in that order. `withheld` counts the others. */ sources: z.array(z.object({ code: z.string(), title: z.string(), number: z.int() })), withheld: count,
  status: z.enum(RUN_STATUSES), reasonCode: z.string().nullable(), startedBy: z.string(), createdAt: at,
});
const compared = z.enum(['same', 'different', 'missing']);
/** What a recommendation rests on, computed from the two rows and their records (evidence.ts). Numbers, yes or no, and one of three words: nothing a row holds. */
export const Evidence = z.object({
  /** As the matching rules of the Data module give it. */ score: z.number().min(0).max(1), /** Likeness of the two cleaned names. */ name: z.number().min(0).max(1),
  /** `missing`: one of the two rows does not give it. */ fields: z.object({ name: compared, email: compared, phone: compared, postcode: compared }),
  /** Whether another row of either record shares an email or a phone with a row of the other record. */ linked: z.object({ email: z.boolean(), phone: z.boolean() }),
  sameSource: z.boolean(), /** Rows in each of the two records. */ rows: z.object({ left: z.int(), right: z.int() }),
});
/** One run of `agents.match` on one pair of party rows. The agent recommends; a person decides in the Data module. */
export const MatchAdvice = z.object({
  id, /** The pair, as the Data module lists it. */ matchId: id, agent: z.object({ name: z.string(), version: z.int() }).nullable(), agentVersionId: id.nullable(),
  /** Null while there is none, and for a run that was stopped before it had one: then `reasonCode` says why. */ recommendation: z.enum(RECOMMENDATIONS).nullable(),
  /** Why there is no reply of a model: `record_restricted`, `no_model_answer`, or the word of the model gateway's refusal. */ reason: z.string().nullable(),
  /** Null for a restricted record, and for a reader who may not read party records. */ evidence: Evidence.nullable(),
  /** The model's reply as it came, cut to 2,000 characters. It can repeat the rows, so it is null, and `hidden` true, for a reader who may not read party records and once either record is restricted. */ explanation: z.string().nullable(), hidden: z.boolean(),
  status: z.enum(RUN_STATUSES), reasonCode: z.string().nullable(), startedBy: z.string(), createdAt: at,
});
/** The figures of a weekly brief: counts and sums only, as they were when the run read them. Money in cents and in millionths of a dollar, as elsewhere. */
export const Figures = z.object({
  /** The seven days the runs and refusals are counted over, as dates in UTC. */ week: z.object({ from: z.string(), to: z.string() }),
  /** By status. Cost and benefit are the owners' estimates; the benefit is for a year. */ initiatives: z.array(z.object({ status: z.string(), count, costCents: z.number(), yearlyBenefitCents: z.number() })),
  spend: z.object({ month: z.string(), spentMicros: z.number(), /** Null when no budget is set. */ budgetMicros: z.number().nullable() }),
  /** Runs of an agent in those days, by the status of the run. The run that wrote the brief is not counted. */ runs: z.object({ total: count, byStatus: z.record(z.string(), count) }),
  /** Model requests the gateway refused before any provider saw them, by its reason. */ refused: z.object({ total: count, byReason: z.record(z.string(), count) }),
  /** Party rows received, rows that joined an existing record, and pairs waiting for a person. */ parties: z.object({ received: count, merged: count, waiting: count }),
});
/** One run of `agents.brief`. The sections of a brief are written from `figures` (brief-text.ts). `figures` and `summary` are null, and `hidden` true, for a reader who may not read what the figures count. */
export const Brief = z.object({
  id, agent: z.object({ name: z.string(), version: z.int() }).nullable(), agentVersionId: id.nullable(),
  /** Null for a run that was stopped before it read them: then `reasonCode` says why. */ figures: Figures.nullable(),
  /** The model's two sentences as they came, cut to 2,000 characters. */ summary: z.string().nullable(),
  /** Why there is no summary: `no_model_answer`, or the word of the model gateway's refusal. */ reason: z.string().nullable(), hidden: z.boolean(),
  status: z.enum(RUN_STATUSES), reasonCode: z.string().nullable(), startedBy: z.string(), createdAt: at,
});
export type EvidenceT = z.infer<typeof Evidence>;
export type MatchAdviceT = z.infer<typeof MatchAdvice>;
export type FiguresT = z.infer<typeof Figures>;
export type BriefT = z.infer<typeof Brief>;
export type AnswerRunT = z.infer<typeof AnswerRun>;
export type SaidT = z.infer<typeof Said>;
export type TriageRunT = z.infer<typeof TriageRun>;
export type TriageDetailT = z.infer<typeof TriageDetail>;
export type ChoicesT = z.infer<typeof Choices>;
export type RulesCountsT = z.infer<typeof Rules>;
export type EvaluationT = z.infer<typeof Evaluation>;

/** An agent that sorts waiting work by the clock. Its runs are started as `createdBy`, under the policy of that moment. */
export const Schedule = z.object({ id, agent: z.object({ name: z.string(), version: z.int() }), agentVersionId: id, initiativeId: id, everyMinutes: z.int(), batch: z.int(), enabled: z.boolean(), /** Why it paused itself, such as a refused start. */ pausedReason: z.string().nullable(),
  createdBy: z.string(), createdAt: at, nextAt: at, lastAt: at.nullable(), lastStarted: count.nullable(), started: count, waiting: count });
export type ScheduleT = z.infer<typeof Schedule>;
export const ScheduleBody = z.strictObject({ initiativeId: id, agentVersionId: id, everyMinutes: z.int().min(5).max(1440), batch: z.int().min(1).max(10) });
const Schedules = z.object({ items: z.array(Schedule) });
/** Start one with POST /api/v1/runs and one of these tasks. */
export const TASK_NAMES = Object.values(TASKS);
export const SPECS = {
  runs: { method: 'GET', path: `${PATH}/runs`, summary: 'Triage runs with their answer and what the keyword rules say, 25 per page', query: PageQuery, response: page(TriageRun), status: 200 },
  run: { method: 'GET', path: `${PATH}/runs/:id`, summary: 'One triage run, step by step', response: TriageDetail, status: 200 },
  choices: { method: 'GET', path: `${PATH}/choices`, summary: 'Cases that can be sorted, 100 per page, agents that can sort them, and agents that can answer a question, recommend on a pair of records or write the brief', query: PageQuery, response: Choices, status: 200 },
  answers: { method: 'GET', path: `${PATH}/answers`, summary: 'The newest 25 questions answered from the knowledge library, with their sources', response: z.object({ items: z.array(AnswerRun) }), status: 200 },
  recommendations: { method: 'GET', path: `${PATH}/recommendations`, summary: 'The newest 200 recommendations of the record matcher on pairs of party rows, with the evidence each rests on', response: z.object({ items: z.array(MatchAdvice) }), status: 200 },
  briefs: { method: 'GET', path: `${PATH}/briefs`, summary: 'The newest 10 weekly briefs with their figures, and the newest 10 runs that wrote none', response: z.object({ items: z.array(Brief) }), status: 200 },
  brief: { method: 'GET', path: `${PATH}/briefs/:id`, summary: 'One weekly brief', response: Brief, status: 200 },
  evaluation: { method: 'GET', path: `${PATH}/evaluation`, summary: 'Counts from the comparison of the keyword rules and the agent', response: z.object({ evaluation: Evaluation.nullable() }), status: 200 },
  schedules: { method: 'GET', path: `${PATH}/schedules`, summary: 'Agents that sort waiting work by the clock', response: Schedules, status: 200 },
  schedule: { method: 'POST', path: `${PATH}/schedules`, summary: 'Have an agent sort waiting work at an interval, as the person who asks', idempotent: true, body: ScheduleBody, response: Schedules, status: 201 },
  pause: { method: 'POST', path: `${PATH}/schedules/:id/pause`, summary: 'Pause a schedule', idempotent: true, response: Schedules, status: 200 },
  resume: { method: 'POST', path: `${PATH}/schedules/:id/resume`, summary: 'Resume a schedule; it is due at once', idempotent: true, response: Schedules, status: 200 },
} satisfies Record<string, RouteSpec>;
