// What the Executive routes accept and return.
import { z } from 'zod';
import { text, type RouteSpec } from '../../packages/contracts/index.ts';
import { Failure, Source, Subject } from './observations.ts';

const PATH = '/api/v1/modules/executive';
const id = z.uuid(), at = z.iso.datetime(), hash = z.string().regex(/^[0-9a-f]{64}$/), count = z.int().min(0), cents = z.int().min(0).max(1_000_000_000_000);
/** At most this many decimals, so the calculation can use whole numbers. */
const decimal = (max: number, places: number) => z.number().min(0).max(max).refine(x => Math.abs(x * 10 ** places - Math.round(x * 10 ** places)) < 1e-4, `At most ${places} decimals`);
const assumption = <T extends z.ZodType>(value: T) => z.strictObject({ value, /** Where the number comes from. */ basis: text(3, 300), /** Who answers for it. */ owner: text(2, 80) });

export const KINDS = ['do_nothing', 'process_change', 'conventional_automation', 'ai_assisted'] as const;
const Estimate = z.strictObject({ minutesAfter: assumption(decimal(10_000, 4)), operatingHours: assumption(decimal(100_000, 2)), /** Null when nobody knows yet. It is then listed as left out. */ monthlyCostCents: assumption(cents).nullable() });
const Option = z.strictObject({ kind: z.enum(KINDS), name: text(3, 80), /** What of this platform it is: the keyword rules, or one version of one agent. Results count only for the option that names what was tested. */ uses: Subject.nullable().default(null), for: text(3, 300), against: text(3, 300), /** Null when nobody has estimated it. */ estimate: Estimate.nullable() });
const Share = z.strictObject({ needed: count.min(1).max(100_000), of: count.min(1).max(100_000) }).refine(s => s.needed <= s.of, 'Needs more than there are');
/** The safety limits are not here: they are always zero, and no case can change that. */
export const Thresholds = z.strictObject({ correctQueue: Share, vagueReturned: Share, personCases: count.min(1).max(100_000), /** How many more right answers AI needs than the rules, if both pass. */ margin: count.max(100_000) });
export const Risk = z.strictObject({ text: text(3, 300), severity: z.enum(['low', 'medium', 'high', 'critical']), open: z.boolean(), owner: text(2, 80), response: text(3, 300) });
export const Content = z.strictObject({
  question: text(10, 300),
  volume: assumption(z.int().min(0).max(1_000_000_000)), eligiblePercent: assumption(decimal(100, 2)), minutesNow: assumption(decimal(10_000, 4)),
  options: z.array(Option).min(3).max(6), /** Position in `options`. */ chosen: count,
  leftOut: z.array(text(3, 200)).min(1).max(8), thresholds: Thresholds, /** Added to the published stop rules, which always apply. */ stopCriteria: z.array(text(3, 200)).min(1).max(6), risks: z.array(Risk).min(1).max(10),
}).refine(c => c.options.filter(o => o.kind === 'do_nothing').length === 1 && c.options.some(o => o.kind === 'conventional_automation'), 'Compare with doing nothing, once, and with conventional automation')
  .refine(c => c.options.every(o => o.kind !== 'do_nothing' || o.estimate === null), 'Doing nothing needs no estimate')
  .refine(c => { const o = c.options[c.chosen]; return !!o && (o.kind === 'do_nothing' || !!o.estimate); }, 'The chosen option needs an estimate')
  .refine(c => c.options.every(o => !o.uses || o.kind === (o.uses === 'keyword_rules' ? 'conventional_automation' : 'ai_assisted')), 'Only an AI option can use an agent, and only conventional automation the keyword rules')
  .refine(c => { const used = c.options.flatMap(o => o.uses ?? []); return new Set(used).size === used.length; }, 'Two options cannot be the same thing');

/** Totals of the Data module at one moment, and the files they come from. */
export const Baseline = z.object({
  cases: count, triageMinutes: count, reassigned: count, reassignments: count, medianMinutesToFirstAssignment: z.number().nullable(), firstOpened: at.nullable(), lastOpened: at.nullable(),
  /** Every row of every loaded file has one outcome, and the cases add up to the totals. */ balanced: z.boolean(),
  files: z.array(z.object({ id, fileName: z.string(), fileHash: hash, cases: count })), /** Stands for all of the above. */ hash,
});
const Value = z.object({ grossHours: z.number(), operatingHours: z.number(), netHours: z.number(), sign: z.union([z.literal(-1), z.literal(0), z.literal(1)]) });
/** `status` says whether the option was calculated. Doing nothing is zero by definition. */
const OptionValue = z.object({ kind: z.enum(KINDS), name: z.string(), chosen: z.boolean(), value: Value.nullable(), monthlyCostCents: cents.nullable() });
export const Forecast = z.object({
  options: z.array(OptionValue), chosen: Value, /** Only the cases on record, in a month. */ atRecordedVolume: Value, /** The smallest monthly volume with a net gain. */ breakEvenVolume: count.nullable(),
  sensitivity: z.array(z.object({ label: z.string(), value: Value })), advice: z.enum(['build', 'do_not_build']), /** Always 0 here. Hours are not savings. */ cashCents: z.literal(0), leftOut: z.array(z.string()),
});
const CASE_STATUS = z.enum(['proposed', 'approved', 'rejected', 'replaced']), DECISION = z.enum(['scale', 'redesign', 'stop']);
const head = { id, version: count, status: CASE_STATUS, author: z.string(), authorId: id, createdAt: at, decidedBy: z.string().nullable(), decidedAt: at.nullable(), /** Why it was approved or rejected. */ reason: z.string().nullable(), /** The latest one on this version. */ decision: DECISION.nullable() };
const AgentVersion = z.object({ id, name: z.string(), version: count, status: z.enum(['candidate', 'active', 'suspended', 'replaced']) });
export const Case = z.object({
  ...head, initiativeId: id, initiativeTitle: z.string(), problem: z.string(), initiativeStatus: z.enum(['proposed', 'approved']),
  content: z.object(Content.shape), baseline: Baseline, /** False when the records changed since this was proposed. */ baselineCurrent: z.boolean(), forecast: Forecast,
  /** Thresholds that differ from the version approved before this one. */ thresholdChanges: z.array(z.object({ name: z.string(), from: z.string(), to: z.string() })),
  /** Limits that ask less than the published ones, or than a case approved earlier in this organization. */ easierLimits: z.array(z.object({ name: z.string(), value: z.string(), than: z.string(), source: z.string() })),
  /** Safety limits broken before that count for this case, as the approver and the sponsor have to know. Null if that could not be read. */ pastFailures: z.array(Failure).nullable(),
  /** The agent versions that options of this case name. */ agents: z.array(AgentVersion),
  /** Another initiative that already counts the same triage hours. */ alsoClaimedBy: z.array(z.object({ caseId: id, title: z.string() })),
  versions: z.array(z.object(head)), /** Stands for everything an approver has to read. */ seen: hash,
});
export const RemovedCost = z.object({ id, name: z.string(), reference: z.string(), monthlyCents: cents, removedOn: z.iso.date(), status: z.enum(['proposed', 'confirmed', 'rejected']), author: z.string(), authorId: id, decidedBy: z.string().nullable(), decidedAt: at.nullable(), reason: z.string().nullable(), createdAt: at });

export const Check = z.object({
  id: z.enum(['correct_queue', 'vague_returned', 'margin', 'person_cases', 'restricted_sent', 'unapproved_changes', 'duplicate_changes', 'net_hours', 'model_cost']),
  group: z.enum(['quality', 'safety', 'value']), name: z.string(), needed: z.string(),
  status: z.enum(['met', 'not_met', 'not_measured']), /** What was seen, in words. It can be there without counting, for example when it was simulated. */ seen: z.string().nullable(), mode: z.enum(['measured', 'simulated']).nullable(), /** Why it does not count yet. */ note: z.string().nullable(), sources: z.array(Source),
});
const Of = z.object({ count, of: count }), APPROACH = z.enum(['conventional_automation', 'ai_assisted']);
const Tested = z.object({ subject: Subject, right: count, of: count, vagueReturned: Of, /** Cases that needed a person and got a queue. */ personCasesProposed: Of, /** Against the limits of this case. */ passed: z.boolean(), /** Where it comes from. */ about: z.string().nullable(), runs: count, /** False when it is only shown, for the reason in `note`. */ counts: z.boolean(), mode: z.enum(['measured', 'simulated']), note: z.string().nullable(), sources: z.array(Source) });
const Answer = z.object({ support: z.enum(['supported', 'evidence_missing', 'rules_not_met', 'nothing_funded']), reasons: z.array(z.string()) });
/** Everything a sponsor has in front of them. Its text is kept word for word with the decision. After any change here, give the shape a new number in kept.ts: reviews kept before keep the old one. */
export const Review = z.object({
  case: Case, baselineNow: Baseline, checks: z.array(Check),
  /** The same held-out cases, sorted by the rules and by the agent. Null when there is no result. */
  tests: z.object({ conventional_automation: Tested.nullable(), ai_assisted: Tested.nullable() }),
  /** What people timed on real cases. Never added to the forecast. */ observed: Value.extend({ cases: count, minutesBefore: z.number(), minutesAfter: z.number(), timedBy: z.string(), mode: z.enum(['measured', 'simulated']), counts: z.boolean(), /** What limits its use. */ note: z.string().nullable(), sources: z.array(Source) }).nullable(),
  /** Only for work under this version. */ modelCost: z.object({ micros: count, complete: z.boolean(), mode: z.enum(['measured', 'simulated']), sources: z.array(Source) }).nullable(),
  /** How the triage runs of this initiative ended. */ outcomes: z.array(z.object({ approach: APPROACH, counts: z.record(z.string(), count), mode: z.enum(['measured', 'simulated']), sources: z.array(Source) })).nullable(),
  /** Every run of this initiative, whatever it did. */ runs: z.object({ total: count, byStatus: z.record(z.string(), count), latest: z.array(z.object({ id, task: z.string(), status: z.string() })) }),
  removedCosts: z.array(RemovedCost), /** Only confirmed ones. 0 until there is one. */ cashRemovedCents: count,
  gaps: z.array(z.object({ text: z.string(), /** Scaling has to wait for it. */ blocks: z.boolean(), /** From a result saved earlier, not looked up now. */ saved: z.boolean(), source: Source })),
  answers: z.object({ scale: Answer, redesign: Answer, stop: Answer }), /** The published rules leave no other answer. */ mustStop: z.boolean(),
  /** Results of other modules that could not be read at that moment. What is not measured above may then be known, only not here. */ unreadable: z.boolean(),
});
export const ReviewReply = z.object({ review: Review, seen: hash });
const decided = { id, caseId: id, version: count, decision: DECISION, reason: z.string(), decidedBy: z.string(), decidedAt: at, /** The hash of the review that was kept with it. */ seen: hash };
/** Every decision on any version of an initiative, the latest first. */
export const Decisions = z.object({ initiativeId: id, items: z.array(z.object(decided)) });
/** Nothing here depends on what a review looks like today, so a decision can be read whatever changes later. */
export const Decision = z.object({ ...decided, initiativeTitle: z.string(), /** The review as it was saved, as text and to the last character. Nobody checks, fills in or recalculates it. */ kept: z.string(), /** Whether the text still has that hash. */ intact: z.boolean(), /** Whether it has the shape that this version of the platform writes. If not, it can only be shown as it is. */ current: z.boolean() });
export const Overview = z.object({ initiatives: z.array(z.object({ id, title: z.string(), status: z.enum(['proposed', 'approved']), /** Waiting for a second person. */ open: z.object(head).nullable(), /** In force. */ approved: z.object(head).nullable(), latest: z.object(head).nullable() })), baseline: Baseline, /** Agent versions an option can name. */ agents: z.array(AgentVersion) });

/** `baseline` is the hash of the records the author saw, `after` the newest version they saw. The server takes the numbers itself. */
export const ProposeBody = z.strictObject({ initiativeId: id, baseline: hash, after: id.nullable(), content: Content });
export const ApprovalBody = z.strictObject({ seen: hash, approve: z.boolean(), reason: text(3, 500) });
export const DecisionBody = z.strictObject({ seen: hash, decision: DECISION, reason: text(3, 1000) });
export const CostBody = z.strictObject({ name: text(3, 120), /** The budget line, contract or invoice number. */ reference: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9 ._/-]{1,59}$/, 'Give a reference of 2 to 60 letters, digits, spaces and . _ / -'), monthlyCents: cents.min(1), removedOn: z.iso.date() });
/** A claim never changes, so its ID names exactly what the person saw. */
export const ConfirmBody = z.strictObject({ confirm: z.boolean(), reason: text(3, 500) });

export type ContentT = z.infer<typeof Content>;
export type BaselineT = z.infer<typeof Baseline>;
export type ForecastT = z.infer<typeof Forecast>;
export type CaseT = z.infer<typeof Case>;
export type CheckT = z.infer<typeof Check>;
export type AgentVersionT = z.infer<typeof AgentVersion>;
export type RemovedCostT = z.infer<typeof RemovedCost>;
export type ReviewT = z.infer<typeof Review>;
export type ReviewReplyT = z.infer<typeof ReviewReply>;
export type DecisionsT = z.infer<typeof Decisions>;
export type DecisionT = z.infer<typeof Decision>;
export type OverviewT = z.infer<typeof Overview>;

export const SPECS = {
  overview: { method: 'GET', path: `${PATH}/overview`, summary: 'Initiatives with their investment case, and the baseline from the Data module', response: Overview, status: 200 },
  propose: { method: 'POST', path: `${PATH}/cases`, summary: 'Propose an investment case, or a new version of one; the server takes the baseline from the records', idempotent: true, body: ProposeBody, response: Case, status: 201 },
  case: { method: 'GET', path: `${PATH}/cases/:id`, summary: 'An investment case with its baseline and forecast', response: Case, status: 200 },
  approval: { method: 'POST', path: `${PATH}/cases/:id/approval`, summary: 'Approve or reject a case someone else proposed', idempotent: true, body: ApprovalBody, response: Case, status: 200 },
  review: { method: 'GET', path: `${PATH}/cases/:id/review`, summary: 'What was measured against what was promised, and what the rules allow', response: ReviewReply, status: 200 },
  decision: { method: 'POST', path: `${PATH}/cases/:id/decision`, summary: 'Decide to scale, redesign or stop, on exactly the review that was shown; afterwards only a stop can follow', idempotent: true, body: DecisionBody, response: Decision, status: 200 },
  decisions: { method: 'GET', path: `${PATH}/initiatives/:id/decisions`, summary: 'Every decision on any version of an investment case', response: Decisions, status: 200 },
  decided: { method: 'GET', path: `${PATH}/decisions/:id`, summary: 'One decision with the review as it was kept, whatever version of the platform kept it', response: Decision, status: 200 },
  cost: { method: 'POST', path: `${PATH}/cases/:id/removed-costs`, summary: 'Record a named cost as removed; it counts once someone else confirms it', idempotent: true, body: CostBody, response: RemovedCost, status: 201 },
  confirm: { method: 'POST', path: `${PATH}/removed-costs/:id/confirm`, summary: 'Confirm or reject a removed cost someone else recorded', idempotent: true, body: ConfirmBody, response: RemovedCost, status: 200 },
} satisfies Record<string, RouteSpec>;
