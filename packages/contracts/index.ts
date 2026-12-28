// Shared contract. Every module imports IDs, envelopes and schemas from here.
// Changes need an ADR and a compatibility test.
import { z } from 'zod';
import { ROLES } from './roles.ts';

export const CONTRACT_VERSION = '1.22.0';
export const EVENT_SCHEMA_VERSION = 1;

export { ROLES };
export const ACTIONS = ['initiative.read', 'initiative.create', 'initiative.approve', 'run.read', 'run.start', 'decision.read',
  'membership.read', 'membership.invite', 'membership.accept', 'membership.change', 'membership.suspend', 'platform.stop', 'platform.resume', 'policy.read', 'policy.draft', 'policy.activate',
  'data.read', 'data.import', 'mapping.propose', 'mapping.approve',
  'agent.read', 'agent.register', 'agent.approve_risk', 'agent.activate', 'agent.suspend',
  'document.read', 'library.read', 'document.manage',
  'model.read', 'model.propose', 'model.approve', 'model.withdraw', 'model.test', 'budget.set',
  'release.read', 'release.propose', 'release.report', 'release.approve', 'release.turn_down',
  'approval.read', 'approval.decide',
  'case.triage', 'case.record_queue', 'tool.call', 'model.call',
  'investment.read', 'investment.propose', 'investment.approve', 'investment.decide'] as const;
export const MODULE_NAMES = ['executive', 'data', 'knowledge', 'ai-infrastructure', 'agents', 'engineering', 'governance'] as const;
/** `waiting`: a person has to approve something first. No worker is held meanwhile. */
export const RUN_STATUSES = ['queued', 'running', 'waiting', 'completed', 'failed', 'cancelled', 'denied'] as const;
export const TERMINAL: readonly RunStatus[] = ['completed', 'failed', 'cancelled', 'denied'];

export type ModuleName = (typeof MODULE_NAMES)[number];
export type Role = (typeof ROLES)[number];
export type Action = (typeof ACTIONS)[number];
export type RunStatus = (typeof RUN_STATUSES)[number];

const id = z.uuid();
/** Trimmed text of a given length. PostgreSQL cannot store a NUL character, so it is refused here. */
export const text = (min: number, max: number) => z.string().trim().min(min).max(max).regex(/^[^\u0000\p{Cs}]*$/u, 'Contains a character that cannot be stored');
const fields = z.record(z.string(), z.unknown());
const at = z.iso.datetime();

/** Derived on the server from a verified session. Never accepted from a client. */
export type Principal = { userId: string; name: string; tenantId: string; tenantName: string; role: Role };

export const LoginBody = z.strictObject({ email: z.email().max(254), password: z.string().min(1).max(200) });
/** `token` is the secret from an invitation link. */
export const AcceptInvitationBody = z.strictObject({ token: z.string().regex(/^[\w-]{43}$/), password: z.string().min(12).max(200) });
const day = z.iso.date(), cents = z.int().min(0).max(1_000_000_000_000), months = z.int().min(1).max(120);
/** The plan is the proposer's estimate and all of it may be left out. Without `ownerId` the proposer owns it. `roiMonths` counts from `targetDate`. */
export const CreateInitiativeBody = z.strictObject({
  title: text(3, 120),
  problem: text(10, 1000),
  ownerId: id.optional(), hardCostCents: cents.optional(), roiMonths: months.optional(), startDate: day.optional(), targetDate: day.optional(),
}).refine(b => !b.startDate || !b.targetDate || b.targetDate >= b.startDate, { path: ['targetDate'], message: 'The target date is before the start date' });
/** `task` is `case_intake` or `<module>.<name>`. The task itself validates `input`. */
export const StartRunBody = z.strictObject({ initiativeId: id, task: z.string().max(100).default('case_intake'), input: fields.default({}) });
/** Lists are newest first. Pass the previous page's `nextCursor` as `before` for older records. */
export const PageQuery = z.strictObject({ before: id.optional() });
/** `refusals=true` leaves out what was allowed. What waits for another person was not allowed, so it stays. */
export const DecisionQuery = PageQuery.extend({ refusals: z.literal('true').optional() });
export const IdParams = z.strictObject({ id });

export const Session = z.object({ userId: id, name: z.string(), tenantId: id, tenantName: z.string(), role: z.enum(ROLES), allowedActions: z.array(z.enum(ACTIONS)), platformStopped: z.boolean() });
export const Initiative = z.object({
  id, title: z.string(), problem: z.string(), status: z.enum(['proposed', 'approved']), version: z.int(),
  createdBy: z.string(), approvedBy: z.string().nullable(), evidenceMode: z.literal('synthetic'), createdAt: at, updatedAt: at,
  /** Estimates by the proposer. Null where none was given. */
  owner: z.string(), hardCostCents: cents.nullable(), roiMonths: months.nullable(), startDate: day.nullable(), targetDate: day.nullable(),
});
export const Receipt = z.object({
  id, kind: z.string().regex(/^[a-z][a-z0-9_]{2,59}$/), committedAt: at, result: fields,
});
/** `result` of a `case_intake_summary` receipt. A module exports a schema like this for each kind it adds. */
export const CaseIntakeResult = z.object({ caseCount: z.int(), byCategory: z.record(z.string(), z.int()), source: z.string() });
export const Run = z.object({
  id, initiativeId: id, initiativeTitle: z.string(), task: z.string(), input: fields, status: z.enum(RUN_STATUSES), reasonCode: z.string().nullable(),
  policyVersion: z.int().nullable(), traceId: z.string(), createdBy: z.string(), version: z.int(), createdAt: at, updatedAt: at,
  receipts: z.array(Receipt),
});
export const EventEnvelope = z.object({
  eventId: id, schemaVersion: z.literal(EVENT_SCHEMA_VERSION), type: z.string(), occurredAt: at, tenantId: id,
  initiativeId: id.nullable(), runId: id.nullable(), actorId: id, actorType: z.enum(['user', 'worker']),
  correlationId: z.string(), causationId: id.nullable(), traceId: z.string(),
  classification: z.literal('internal'), evidenceMode: z.literal('synthetic'), data: z.record(z.string(), z.unknown()),
});
export const Decision = z.object({
  id, actor: z.string(), action: z.string(), resourceId: id.nullable(), /** `review` means not yet: nothing happened, and another person has to decide something first. */ outcome: z.enum(['allow', 'deny', 'review']),
  reasonCode: z.string(), policyVersion: z.int().nullable(), correlationId: z.string(), decidedAt: at,
});
export const ErrorEnvelope = z.object({
  error: z.object({ code: z.string(), reason: z.string(), message: z.string(), correlationId: z.string(), runId: id.optional() }),
});

export type SessionT = z.infer<typeof Session>;
export type InitiativeT = z.infer<typeof Initiative>;
export type RunT = z.infer<typeof Run>;
export type EventT = z.infer<typeof EventEnvelope>;
export type DecisionT = z.infer<typeof Decision>;
export type ErrorT = z.infer<typeof ErrorEnvelope>;

const list = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item) });
export const page = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), nextCursor: id.nullable() });
export type Page<T> = { items: T[]; nextCursor: string | null };

export type RouteSpec = {
  method: 'GET' | 'POST'; path: string; summary: string; public?: boolean; idempotent?: boolean;
  body?: z.ZodType; query?: z.ZodObject; response: z.ZodType; status: number;
};
export const ROUTES: RouteSpec[] = [
  { method: 'GET', path: '/api/v1/health', summary: 'API and database health', public: true, response: z.object({ status: z.literal('ok'), contractVersion: z.string() }), status: 200 },
  { method: 'GET', path: '/api/v1/openapi.json', summary: 'This contract', public: true, response: z.record(z.string(), z.unknown()), status: 200 },
  { method: 'POST', path: '/api/v1/session', summary: 'Sign in', public: true, body: LoginBody, response: Session, status: 200 },
  { method: 'GET', path: '/api/v1/session', summary: 'Current principal', response: Session, status: 200 },
  { method: 'POST', path: '/api/v1/session/revoke', summary: 'Sign out', response: z.object({ revoked: z.literal(true) }), status: 200 },
  { method: 'POST', path: '/api/v1/invitations/accept', summary: 'Accept an invitation and choose a password', public: true, body: AcceptInvitationBody, response: z.object({ accepted: z.literal(true) }), status: 200 },
  { method: 'GET', path: '/api/v1/initiatives', summary: 'List initiatives, 100 per page', query: PageQuery, response: page(Initiative), status: 200 },
  { method: 'POST', path: '/api/v1/initiatives', summary: 'Propose an initiative', idempotent: true, body: CreateInitiativeBody, response: Initiative, status: 201 },
  { method: 'GET', path: '/api/v1/initiatives/:id', summary: 'Read an initiative', response: Initiative, status: 200 },
  { method: 'POST', path: '/api/v1/initiatives/:id/approve', summary: 'Approve an initiative proposed by someone else', idempotent: true, response: Initiative, status: 200 },
  { method: 'GET', path: '/api/v1/runs', summary: 'List runs, 100 per page', query: PageQuery, response: page(Run), status: 200 },
  { method: 'POST', path: '/api/v1/runs', summary: 'Start a run; a refused start is recorded as a denied run', idempotent: true, body: StartRunBody, response: Run, status: 202 },
  { method: 'GET', path: '/api/v1/runs/:id', summary: 'Read a run', response: Run, status: 200 },
  { method: 'GET', path: '/api/v1/runs/:id/events', summary: 'Run timeline', response: list(EventEnvelope), status: 200 },
  { method: 'GET', path: '/api/v1/decisions', summary: 'Policy decisions, 100 per page', query: DecisionQuery, response: page(Decision), status: 200 },
];
