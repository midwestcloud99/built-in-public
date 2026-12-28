import type pg from 'pg';
// What a module builds on. A module exports one PlatformModule from modules/<name>/index.ts, and it is
// registered in modules/registry.ts. Modules never edit the API server or the worker.
import type { FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { ACTIONS, MODULE_NAMES, type Action, type ErrorT, type ModuleName, type Principal, type RouteSpec } from '../contracts/index.ts';
import { activePolicy, appendEvent, recordDecision, type Access, type Tx } from '../persistence/index.ts';
import { decide, permits, type FactsArg, type PolicyResult } from '../security/policy.ts';
import { newTraceId } from '../telemetry/index.ts';
import { caseIntake } from './case-intake.ts';
import { changeProblem, type Change, type Proposal } from './changes.ts';
import { callProblem, guardProblem, type OutsideCall } from './outside.ts';

export { defineChange, type Change, type Proposal } from './changes.ts';
export { CallNotMade, CallRefused, PermanentError, type CallIo, type OutsideCall } from './outside.ts';

export type Result = { status: number; body: unknown };
/** One request, inside one transaction limited to the caller's organization. */
export type Ctx = { req: FastifyRequest; tx: Tx; who: Principal; /** Stays true until this request is saved. */ access: Access; id: string; correlationId: string; /** This request holds the exclusive lock. */ exclusive?: boolean; /** Actions whose decision has been recorded for this request. */ decided?: Set<string>; /** Actions judge() was asked about. */ judged?: Set<string> };
/** Changing people, the active policy, an agent's release or the stop switch waits for work in progress, and new work waits for it. Reading waits for nothing. */
export const lockMode = (action: Action | undefined, method: string) => method === 'GET' ? 'read' : action && /^((membership|platform)\.(?!read$)|policy\.activate$|agent\.(activate|suspend)$)/.test(action) ? 'change' : 'act';
export type Handler = (c: Ctx) => Promise<Result>;
/** The server checks `action` before calling the handler. Call authorize() as well when the answer depends on the record. */
export type ModuleRoute = { spec: RouteSpec; action: Action; handler: Handler };

/** Runs inside the transaction that saves its receipts. Database work only: no network calls here. */
export type TaskContext = { tx: Tx; tenantId: string; runId: string; initiativeId: string; actorId: string; traceId: string; input: Record<string, unknown> };
export type TaskReceipt = { kind: string; result: Record<string, unknown> };
/** `action` is what the person must be allowed to do. Use run.start only for a task that reads and summarizes. */
type TaskBase = { /** Fields of the input that hold what a person wrote. The lists of runs leave them out; the module shows them to whoever may read them. */ hides?: readonly string[]; action: Action; input: z.ZodType<Record<string, unknown>> };
export type SimpleTask = TaskBase & { execute: (c: TaskContext) => Promise<TaskReceipt[]> };
/** For a task that calls outside the database. next() is asked again after every call, and after a restart, so it must decide only from the database and `results`: the saved result of each finished step. */
export type SteppedTask = TaskBase & { calls: Record<string, OutsideCall>; /** Changes a person must approve each time. */ changes?: readonly Change[]; next: (c: TaskContext & { results: Record<string, Record<string, unknown>> }) => Promise<Next> };
/** A rule refuses to let the run go on. Unlike a thrown error, it keeps what the task has saved, records the refusal of `action` on this record, and cancels the run with this reason. */
export type Stop = { stop: string; action: Action; recordId: string };
/** One call to make now, one change for a person to approve, a refusal, or the receipts that finish the run. A step is a name used once per run. An approved change also finishes it. */
export type Next = { step: string; call: string; request: Record<string, unknown> } | Proposal | Stop | { receipts: TaskReceipt[] };
export type Task = SimpleTask | SteppedTask;
/** Starts a run inside the caller's transaction, as that person and under the policy of this moment: the same checks and records as POST /runs. */
export type Start = (tx: Tx, who: { tenantId: string; userId: string }, body: { initiativeId: string; task: string; input: Record<string, unknown> }) => Promise<Result>;
/** `tick` is called every few seconds by the API, for work that begins by the clock. */
export type PlatformModule = { name: ModuleName; routes?: ModuleRoute[]; tasks?: Record<string, Task>; tick?: (c: { pool: pg.Pool; start: Start }) => Promise<void> };

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, readonly reason: string, message: string) { super(message); }
}
const MESSAGES: Record<string, string> = {
  role_not_permitted: 'Your role does not permit this action.',
  separation_of_duties: 'This needs a different person: you cannot decide on your own work or access.',
  not_awaiting_decision: 'This has already been decided.',
  mapping_replaced: 'A newer proposal replaced this one. Check that one instead.',
  files_changed: 'The files waiting for this mapping changed while you were looking. Check the list again.',
  platform_stopped: 'The platform is stopped. Work can start again once an admin or reviewer resumes it.',
  not_stopped: 'The platform is not stopped.',
  already_stopped: 'The platform is already stopped.',
  cannot_invite: 'This address cannot be invited. It may already belong to someone.',
  link_already_used: 'This invitation link was already created. Make a new one.',
  same_role: 'This person already has that role.',
  access_ended: 'This person no longer has access.',
  already_active: 'This policy is already active.',
  policy_not_ready: 'This policy did not pass its tests.',
  policy_changed: 'The active policy changed while you were looking. Check the differences again.',
  restore_needs_draft: 'A policy is active, so going back needs two people: an admin drafts from the earlier policy, and a reviewer activates it.',
  last_admin: 'The organization needs at least one active admin.',
  policy_drops_actions: 'The active policy gives rights to actions this version of the platform does not know, and a draft would leave them out. Load the policies again, read which ones, and confirm.',
  policy_outdated: 'Another policy became active in the meantime. Make a new draft from it.',
  policy_unchanged: 'This draft changes nothing.',
  registration_incomplete: 'An agent needs an owner in your organization and stop conditions.',
  risk_tier_not_permitted: 'Agents of this risk tier are prohibited.',
  evaluation_missing: 'This version has no passing test results with its limits stated.',
  evaluation_changed: 'Newer test results were recorded while you were looking. Read them first.',
  version_changed: 'This agent\'s active version changed while you were looking. Check what you would replace now.',
  risk_approval_required: 'Not yet: this risk tier also needs a risk approval from another reviewer.',
  risk_approval_not_needed: 'This version is not waiting for a risk approval.',
  not_a_candidate: 'This version is not waiting for a decision.',
  not_active: 'This agent has no active version.',
  not_owner: 'Only the agent\'s owner can do this.',
  owner_active: 'This agent already has an owner who can look after it.',
  cannot_register: 'This name is taken, or your organization has reached 100 agents.',
  approval_expired: 'This request has ended. It has to be asked for again with a new run.',
  approval_used: 'This request is already settled.',
  approval_mismatch: 'This is not the change you were shown. Load the list again and read it.',
  reason_required: 'Say why.',
  facts_missing: 'Something needed to decide this could not be confirmed, so the request was refused.',
  invalid_role: 'No such role.',
  initiative_not_approved: 'This initiative must be approved before a run can start.',
  policy_unavailable: 'No active policy was found, so the request was refused.',
  policy_invalid: 'The active policy is not valid, so the request was refused.',
  not_found: 'No such record in your organization.',
};
export const ok = (body: unknown, status = 200): Result => ({ status, body });
export const refuse = (c: Ctx, status: number, code: string, reason: string, runId?: string): Result =>
  ({ status, body: { error: { code, reason, message: MESSAGES[reason] ?? 'The request was refused.', correlationId: c.correlationId, ...(runId ? { runId } : {}) } } satisfies ErrorT });

/** The policy's answer, not yet recorded. For a route that can still refuse for a reason of its own: pass the final answer to recorded(). */
export async function judge<A extends Action>(c: Ctx, action: A, ...facts: FactsArg<A>): Promise<PolicyResult> {
  if (lockMode(action, 'POST') === 'change' && !c.exclusive) throw Error(`A route that checks ${action} must declare an action of that kind`);
  (c.judged ??= new Set()).add(action);
  return decide(await activePolicy(c.tx), caller(c), action, ...facts);
}
/** Evaluates policy and records it. Refusals are always recorded; allowed reads are not, to keep the log useful. */
export async function authorize<A extends Action>(c: Ctx, action: A, resourceId: string | null, ...facts: FactsArg<A>) {
  return recorded(c, action, resourceId, await judge(c, action, ...facts));
}
export const caller = (c: Ctx) => ({ actorId: c.who.userId, role: c.access.role, stopped: c.access.stopped });
export async function recorded<T extends PolicyResult>(c: Ctx, action: Action, resourceId: string | null, verdict: T): Promise<T> {
  (c.decided ??= new Set()).add(action);
  if (verdict.allow && action.endsWith('.read')) return verdict;
  await recordDecision(c.tx, { ...verdict, tenantId: c.who.tenantId, actorId: c.who.userId, action, resourceId, correlationId: c.correlationId });
  return verdict;
}
/** Wraps a module handler so that it cannot run without its declared permission. */
export const guarded = ({ action, handler }: ModuleRoute): Handler => async c => {
  const verdict = permits(await activePolicy(c.tx), { ...caller(c), action });
  if (!verdict.allow) { await recorded(c, action, c.id || null, verdict); return refuse(c, 403, 'forbidden', verdict.reasonCode); }
  const result = await handler(c);
  // Otherwise the role check below would be recorded as the answer, even for a refusal.
  for (const a of c.judged ?? []) if (!c.decided?.has(a)) throw Error(`A route judged ${a} but did not record the answer`);
  // The handler's own decision about the record is the better evidence. Without one, record the role check.
  if (!c.decided?.has(action)) await recorded(c, action, c.id || null, verdict);
  return result;
};
/** Same answer whether the record is missing or belongs to another organization. */
export async function notFound(c: Ctx, action: Action, resourceId: string) {
  await recorded(c, action, resourceId, { allow: false, reasonCode: 'not_found', policyVersion: null });
  return refuse(c, 404, 'not_found', 'not_found');
}
export const event = (c: Ctx, type: string, initiativeId: string | null, runId: string | null, traceId: string, data: Record<string, unknown>) =>
  appendEvent(c.tx, { type, tenantId: c.who.tenantId, initiativeId, runId, traceId, data, actorId: c.who.userId, actorType: 'user', correlationId: c.correlationId, causationId: null });
/** An event about no initiative and no run, with a trace of its own. */
export const tell = (c: Ctx, type: string, data: Record<string, unknown>) => event(c, type, null, null, newTraceId(), data);
/** The request's body, as the route's schema has checked it. */
export const body = <T extends z.ZodType>(c: Ctx) => c.req.body as z.infer<T>;

/** Stops startup if two modules could collide or a module reaches outside its own names. */
export function checkModules(modules: readonly PlatformModule[]) {
  const names = new Set<string>(), routes = new Set<string>();
  for (const m of modules) {
    if (!MODULE_NAMES.includes(m.name) || names.has(m.name)) throw Error(`Unknown or repeated module: ${m.name}`);
    names.add(m.name);
    for (const { spec, action } of m.routes ?? []) {
      const key = `${spec.method} ${spec.path}`;
      const prefix = `/api/v1/modules/${m.name}`;
      if (!spec.path.startsWith(`${prefix}/`) || !/^(\/([a-z0-9][a-z0-9-]*|:id))+$/.test(spec.path.slice(prefix.length))) throw Error(`${key} must be ${prefix}/ followed by plain names or :id`);
      if (!ACTIONS.includes(action)) throw Error(`${key} must declare a known action`);
      if (spec.public) throw Error(`${key}: module routes always need sign-in`);
      if (spec.method === 'POST' && !spec.idempotent) throw Error(`${key}: module writes must be idempotent`);
      if (routes.has(key)) throw Error(`${key} is registered twice`);
      routes.add(key);
    }
    for (const [name, task] of Object.entries(m.tasks ?? {})) {
      if (!name.startsWith(`${m.name}.`)) throw Error(`Task ${name} must start with ${m.name}.`);
      if (!ACTIONS.includes(task.action)) throw Error(`Task ${name} must declare a known action`);
      for (const [callName, call] of Object.entries('calls' in task ? task.calls : {})) { const problem = callProblem(call); if (problem) throw Error(`Call ${callName} of task ${name} ${problem}`); }
      const problem = changeProblem('changes' in task ? task.changes ?? [] : []); if (problem) throw Error(`Task ${name}: ${problem}`);
    }
  }
  const around = guardProblem(modules.flatMap(m => Object.entries(m.tasks ?? {})).flatMap(([task, t]) => Object.entries('calls' in t ? t.calls : {}).map(([name, call]) => ({ where: `Call ${name} of task ${task}`, name, call }))));
  if (around) throw Error(around);
}
export const collectTasks = (modules: readonly PlatformModule[]): Map<string, Task> =>
  new Map([['case_intake', caseIntake], ...modules.flatMap(m => Object.entries(m.tasks ?? {}))]);
