// What this module needs to hear from whoever runs the work. Until something provides it, every result is "not measured yet".
// agents.ts supplies it from the Agents module. Nothing here invents a result.
import { z } from 'zod';
import type { Tx } from '../../packages/persistence/index.ts';

const count = z.int().min(0);
/** `simulated` is anything that came from a stand-in, such as the simulated model. It is shown, and never counts as a result. */
export const Mode = z.enum(['measured', 'simulated']);
export const Source = z.object({ label: z.string().min(1).max(200), /** A page of this portal. */ path: z.string().regex(/^\/platform(\/[\w-]+)*(#[\w-]+)?$/) });
const proof = { mode: Mode, sources: z.array(Source).min(1).max(20) };
/** `count` and `of` cover the work that may count: started under this version of the case, with the agent it names. `elsewhere` is how often the limit was broken by any other run of this approach for this initiative. A broken limit is never forgotten. */
const Tally = z.object({ count, of: count, elsewhere: count, ...proof }).refine(t => t.count <= t.of, 'More than there were');
const Approach = z.enum(['conventional_automation', 'ai_assisted']), Share = z.object({ needed: count, of: count });
/** What the keyword rules of the Agents module are called, where an agent would have the ID of its version. */
export const RULES = 'keyword_rules';
export const Subject = z.union([z.literal(RULES), z.uuid()]);
export const Evaluation = z.object({
  approach: Approach, subject: Subject, /** Where its start stands in the order of events (`event.seq`). A clock can step back, this cannot. Null only for the saved run of the rules, which is tied to a case by its limits. */ seq: count.nullable(), ...proof,
  /** The limits that were fixed when it was run. It counts only for a case with the same ones, so nobody can fit limits to a result. `margin` is null for the rules. */
  limits: z.object({ correctQueue: Share, vagueReturned: Share, personCases: count, margin: count.nullable() }).nullable(),
  /** What a reader has to know about where it comes from. */ about: z.string().min(1).max(500).nullable(),
  /** Held-out cases only. Every run counts, so a bad one must be reported too. */
  correctQueue: z.object({ count, of: count }), /** Cases that needed a person and got a queue instead. */ personCasesProposed: z.object({ count, of: count }), vagueReturned: z.object({ count, of: count }),
}).refine(e => [e.correctQueue, e.personCasesProposed, e.vagueReturned].every(t => t.count <= t.of), 'More than there were').refine(e => e.approach === 'ai_assisted' ? e.subject !== RULES && e.seq !== null : e.subject === RULES, 'An agent test names the agent version and its place in the order of events');
/** What the runs of this initiative left on record, for one approach. */
const Runs = z.object({
  approach: Approach, /** Runs started under this version of the case, whatever they did. */ started: count,
  /** Restricted cases whose text reached a model, of all restricted cases tried. */ restrictedSent: Tally.nullable(),
  /** Recorded changes without a valid approval, of all recorded changes. */ unapprovedChanges: Tally.nullable(),
  /** Cases changed more than once, of all changed cases. */ duplicateChanges: Tally.nullable(), /** Of those changed cases, the ones whose worker stopped after the approval and before the change was recorded. */ changedAfterRestart: count,
  /** How runs ended, in words with underscores. */ outcomes: z.object({ counts: z.record(z.string(), count), ...proof }).nullable(),
});
export const Observations = z.object({
  evaluations: z.array(Evaluation).max(100), runs: z.array(Runs).max(2),
  /** What models used, in millionths of a dollar. `complete` is false while some of it is unknown. */ cost: z.object({ micros: count, complete: z.boolean(), ...proof }).nullable(),
  /** Only if a person really timed it. The time before comes from the records of these cases, not from here. */
  effort: z.object({ approach: Approach, subject: Subject, /** Where the first of these runs stands in the order of events. */ seq: count, caseIds: z.array(z.uuid()).min(1).max(5000), minutes: z.number().min(0).max(1e6), operatingHours: z.number().min(0).max(1e5), timedBy: z.string().min(1).max(120), ...proof }).nullable(),
});
export type ObservationsT = z.infer<typeof Observations>;
export type EvaluationT = z.infer<typeof Evaluation>;
/** `from` is a place in the order of events: only work started after it may count as a success. `agentVersionId` limits that to one agent version, and null to none in particular. */
export type Scope = { from: number; agentVersionId: string | null };
/** Reads inside the caller's transaction, which is limited to one organization. Null means nothing has been observed. If it fails, nothing counts and scaling is refused. */
export type ObservationReader = (tx: Tx, initiativeId: string, scope: Scope) => Promise<z.input<typeof Observations> | null>;
const LIMITS = ['person_cases', 'restricted_sent', 'unapproved_changes', 'duplicate_changes'] as const;
/** A safety limit that was broken before, for one place where it happened. `initiative` is null for a test that belongs to none. */
export const Failure = z.object({ limit: z.enum(LIMITS), /** What broke it. */ approach: Approach, /** How often, or how many of how many. */ seen: z.string().min(1).max(100), initiativeId: z.uuid().nullable(), initiative: z.string().nullable(), /** True if it happened elsewhere, by the agent version or the rules that the case names. False for the case's own initiative. */ same: z.boolean(), simulated: z.boolean(), source: Source });
export type FailureT = z.infer<typeof Failure>;
/** Every broken safety limit that counts for a case of this initiative: its own, and wherever the agent version or the keyword rules named in `subject` worked. */
export type HistoryReader = (tx: Tx, initiativeId: string, subject: string | null) => Promise<FailureT[]>;
export const noHistory: HistoryReader = async () => [];
export const nothingObserved: ObservationReader = async () => null;
