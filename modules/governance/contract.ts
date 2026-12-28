// What the governance routes accept and return. The portal page uses the same types.
import { z } from 'zod';
import { ACTIONS, ROLES, text, type RouteSpec } from '../../packages/contracts/index.ts';

const PATH = '/api/v1/modules/governance';
export const INVITATION_HOURS = 72;
export const Person = z.object({
  id: z.uuid(), name: z.string(), email: z.string(), role: z.enum(ROLES), status: z.enum(['invited', 'active', 'suspended']),
  /** When the open invitation ends. Null when there is none, or it has ended. */
  invitedUntil: z.iso.datetime().nullable(),
  /** The account ended for good: its invitation was withdrawn, or the person came back with a new account. */
  retired: z.boolean(),
});
export const Access = z.object({
  people: z.array(Person),
  stop: z.object({ stopped: z.boolean(), byId: z.uuid().nullable(), by: z.string().nullable(), reason: z.string().nullable(), changedAt: z.iso.datetime() }),
});
export type PersonT = z.infer<typeof Person>;
export type AccessT = z.infer<typeof Access>;
/** The browser makes the link's secret and sends only its SHA-256 hash, so the server never holds a usable link. */
export const InviteBody = z.strictObject({ email: z.email().max(254), name: text(1, 120), role: z.enum(ROLES), tokenHash: z.string().regex(/^[0-9a-f]{64}$/) });
export const RoleBody = z.strictObject({ role: z.enum(ROLES) });
export const StopBody = z.strictObject({ reason: text(3, 300) });
export const PolicyVersion = z.object({
  id: z.uuid(), version: z.int(), status: z.enum(['active', 'draft', 'earlier']), note: z.string().nullable(), basedOn: z.int().nullable(),
  /** Null means it came with the platform. */
  authorId: z.uuid().nullable(), author: z.string().nullable(), approver: z.string().nullable(), createdAt: z.iso.datetime(), activatedAt: z.iso.datetime().nullable(),
  /** Null when this version of the platform cannot read it. */
  allow: z.record(z.string(), z.array(z.string())).nullable(),
  /** What activating it now would change. Null when either policy cannot be read. */
  changes: z.array(z.object({ action: z.string(), role: z.string(), added: z.boolean() })).nullable(),
  /** Why it cannot become active. Empty means it passed its tests. */
  problems: z.array(z.string()),
  /** Only while no policy is readable: what restoring it would also grant, because it is older than these actions. */
  additions: z.array(z.object({ action: z.string(), role: z.string() })),
  /** What restoring it would take away, because admins and operators may never approve. */
  removals: z.array(z.object({ action: z.string(), role: z.string() })),
  /** Actions it gives to someone that this version of the platform does not know. A draft cannot hold them, so a policy made from here takes them away. */
  unknownActions: z.array(z.string()),
});
export const Policies = z.object({ items: z.array(PolicyVersion), /** The actions a policy can set. */ actions: z.array(z.string()),
  /** Those the active policy does not mention, so nobody has them, with the roles they had in the newest earlier policy that mentions them (`from`). Listed for nobody is a choice and is not here. Empty when no policy can be read. */
  missing: z.array(z.object({ action: z.string(), roles: z.array(z.string()), from: z.int().nullable() })) });
export type PolicyVersionT = z.infer<typeof PolicyVersion>;
export type PoliciesT = z.infer<typeof Policies>;
export const DraftBody = z.strictObject({ note: text(3, 300), basedOn: z.int().positive(), allow: z.partialRecord(z.enum(ACTIONS), z.array(z.enum(ROLES)).max(ROLES.length)),
  /** The active policy's `unknownActions`, to confirm that the draft leaves them out. Needed only when there are some. */
  dropping: z.array(z.string().max(100)).max(200).optional() });
const name = z.string().regex(/^[a-z][a-z0-9.-]{1,59}$/, 'Use lower-case letters, digits, dots and hyphens');
const names = (max: number) => z.array(name).max(max).refine(a => new Set(a).size === a.length, 'Has a repeated name');
/** Everything that makes this agent what it is. Frozen when registered. */
export const AgentSpec = z.strictObject({
  purpose: text(10, 500), instructions: text(1, 6000), riskTier: z.enum(['R1', 'R2', 'R3', 'R4']), models: names(10), tools: names(20),
  /** Restricted records always go to a person, so an agent cannot be granted them. */
  maxClassification: z.enum(['public', 'internal']), budgetCents: z.int().min(0).max(100_000), memoryDays: z.int().min(0).max(365), stopConditions: text(0, 1000),
  suite: z.strictObject({ name: text(3, 120), criticalCases: z.int().min(1).max(10_000), qualityCases: z.int().min(1).max(10_000), qualityNeeded: z.int().min(1).max(10_000) }).refine(s => s.qualityNeeded <= s.qualityCases, 'Needs more passes than it has cases'),
});
export const Evaluation = z.object({ id: z.uuid(), criticalPassed: z.int(), qualityPassed: z.int(), passed: z.boolean(), limitations: z.string(), evidence: z.string(), recordedBy: z.string(), recordedAt: z.iso.datetime() });
export const AgentVersion = z.object({
  id: z.uuid(), version: z.int(), status: z.enum(['candidate', 'active', 'suspended', 'replaced', 'withdrawn']), spec: AgentSpec, hash: z.string(), authorId: z.uuid(), author: z.string(), riskApproverId: z.uuid().nullable(), riskApprover: z.string().nullable(), /** The results it was given on; it counts only while they are the newest. */ riskEvaluationId: z.uuid().nullable(),
  approver: z.string().nullable(), createdAt: z.iso.datetime(), activatedAt: z.iso.datetime().nullable(), suspendedReason: z.string().nullable(), /** Newest first; at most 10, with the full count beside it. */ evaluations: z.array(Evaluation), evaluationCount: z.int(),
});
export const Agent = z.object({ id: z.uuid(), name: z.string(), ownerId: z.uuid(), owner: z.string(), /** Whether the owner is active and may still register agents. False pauses the agent until someone takes it over. */ ownerActive: z.boolean(), /** The active version, then the newest 10 others. */ versions: z.array(AgentVersion) });
export const Agents = z.object({ items: z.array(Agent) });
export type AgentSpecT = z.infer<typeof AgentSpec>;
export type AgentVersionT = z.infer<typeof AgentVersion>;
export type AgentT = z.infer<typeof Agent>;
export type AgentsT = z.infer<typeof Agents>;
export const AgentBody = z.strictObject({ name, spec: AgentSpec });
export const VersionBody = z.strictObject({ spec: AgentSpec });
export const EvaluationBody = z.strictObject({ criticalPassed: z.int().min(0), qualityPassed: z.int().min(0), limitations: text(0, 1000), evidence: text(3, 300) });
/** The newest test results the person read. */
export const ReleaseBody = z.strictObject({ evaluationId: z.uuid().nullable() });
/** Also the active version the person was shown, or null if there was none. */
export const ActivateAgentBody = z.strictObject({ evaluationId: z.uuid().nullable(), replaces: z.uuid().nullable() });
const madeVersion = z.object({ agentId: z.uuid(), id: z.uuid(), version: z.int() });
/** The active policy the person was looking at, or null if none was readable. */
export const ActivateBody = z.strictObject({ replaces: z.int().positive().nullable() });
/** One change a run asks for, exactly as it will be made. */
export const Approval = z.object({
  id: z.uuid(), runId: z.uuid(), initiativeTitle: z.string(), action: z.string(), recordId: z.uuid(), /** Of the record, when this was asked. If it differs later, the change is refused. */ revision: z.string(),
  /** Which change it is, and what that means in words. Null for one asked before this was recorded; those can no longer be used. */ change: z.object({ name: z.string(), title: z.string() }).nullable(),
  payload: z.record(z.string(), z.unknown()), /** Of the change's name and the payload together. */ payloadHash: z.string(), /** The original text the proposal rests on. */ source: z.string().nullable(), /** There was a text, but its record is now restricted. */ sourceHidden: z.boolean(), policyVersion: z.int(),
  /** The agent version that proposed it. Null when a task without an agent did. */
  agent: z.object({ name: z.string(), version: z.int(), authorId: z.uuid(), ownerId: z.uuid() }).nullable(),
  /** Models the agent names that are withdrawn or not approved for it now. Only while the approval could still be used, and only if there are some. The change is then refused. */ missingModels: z.array(z.string()).optional(),
  requestedById: z.uuid(), requestedBy: z.string(), requestedAt: z.iso.datetime(), expiresAt: z.iso.datetime(),
  status: z.enum(['waiting', 'approved', 'rejected', 'used', 'expired', 'void']), voidReason: z.string().nullable(), approver: z.string().nullable(), reason: z.string().nullable(), decidedAt: z.iso.datetime().nullable(),
});
export const Approvals = z.object({
  /** At most 5 for each person who asked, oldest first, and everyone's first before anyone's second. Null for someone who neither decides nor audits. */
  waiting: z.array(Approval).nullable(),
  /** How many more are waiting that are not in `waiting`. */
  more: z.array(z.object({ requestedBy: z.string(), count: z.int() })),
  /** The caller's own, the newest 20, open ones first. */
  mine: z.array(Approval),
  /** Decided, used, expired or void: the newest 5 for each person who asked. */
  settled: z.array(Approval).nullable(),
});
export type ApprovalT = z.infer<typeof Approval>;
export type ApprovalsT = z.infer<typeof Approvals>;
/** `payloadHash` names the change the person read. */
export const DecideBody = z.strictObject({ approve: z.boolean(), reason: text(3, 300), payloadHash: z.string().regex(/^[0-9a-f]{64}$/) });
const done = z.object({ done: z.literal(true) });

export const SPECS = {
  access: { method: 'GET', path: `${PATH}/access`, summary: 'People and the stop switch', response: Access, status: 200 },
  invite: { method: 'POST', path: `${PATH}/invitations`, summary: 'Invite someone, or replace their invitation', idempotent: true, body: InviteBody, response: z.object({ personId: z.uuid(), expiresAt: z.iso.datetime() }), status: 201 },
  role: { method: 'POST', path: `${PATH}/people/:id/role`, summary: 'Change a role; ends the person\'s sessions', idempotent: true, body: RoleBody, response: done, status: 200 },
  suspend: { method: 'POST', path: `${PATH}/people/:id/suspend`, summary: 'Remove access, or withdraw an invitation', idempotent: true, response: done, status: 200 },
  stop: { method: 'POST', path: `${PATH}/stop`, summary: 'Stop all new and queued work', idempotent: true, body: StopBody, response: done, status: 200 },
  resume: { method: 'POST', path: `${PATH}/resume`, summary: 'Resume after someone else stopped the platform', idempotent: true, response: done, status: 200 },
  policies: { method: 'GET', path: `${PATH}/policies`, summary: 'The active policy, then the newest 50 drafts and 50 earlier policies, each with its test results', response: Policies, status: 200 },
  draft: { method: 'POST', path: `${PATH}/policies`, summary: 'Draft a policy from the active one', idempotent: true, body: DraftBody, response: z.object({ id: z.uuid(), version: z.int() }), status: 201 },
  activate: { method: 'POST', path: `${PATH}/policies/:id/activate`, summary: 'Activate someone else\'s draft, or restore an earlier policy when none is readable', idempotent: true, body: ActivateBody, response: done, status: 200 },
  agents: { method: 'GET', path: `${PATH}/agents`, summary: 'Registered agents, their versions and test results', response: Agents, status: 200 },
  registerAgent: { method: 'POST', path: `${PATH}/agents`, summary: 'Register an agent; the caller owns it', idempotent: true, body: AgentBody, response: madeVersion, status: 201 },
  agentVersion: { method: 'POST', path: `${PATH}/agents/:id/versions`, summary: 'Register a new version of your agent', idempotent: true, body: VersionBody, response: madeVersion, status: 201 },
  takeAgent: { method: 'POST', path: `${PATH}/agents/:id/owner`, summary: 'Take over an agent whose owner has left', idempotent: true, response: done, status: 200 },
  suspendAgent: { method: 'POST', path: `${PATH}/agents/:id/suspend`, summary: 'Suspend an agent; only a new version can bring it back', idempotent: true, body: StopBody, response: done, status: 200 },
  evaluate: { method: 'POST', path: `${PATH}/agent-versions/:id/evaluations`, summary: 'Record test results for a version', idempotent: true, body: EvaluationBody, response: z.object({ id: z.uuid(), passed: z.boolean() }), status: 201 },
  approveRisk: { method: 'POST', path: `${PATH}/agent-versions/:id/risk-approval`, summary: 'Accept the risk of an R3 version; does not activate it', idempotent: true, body: ReleaseBody, response: done, status: 200 },
  activateAgent: { method: 'POST', path: `${PATH}/agent-versions/:id/activate`, summary: 'Activate a version someone else wrote and tested', idempotent: true, body: ActivateAgentBody, response: done, status: 200 },
  approvals: { method: 'GET', path: `${PATH}/approvals`, summary: 'Changes waiting for a person, the caller\'s own requests, and what was decided', response: Approvals, status: 200 },
  decide: { method: 'POST', path: `${PATH}/approvals/:id/decide`, summary: 'Approve or reject one exact change someone else asked for', idempotent: true, body: DecideBody, response: done, status: 200 },
} satisfies Record<string, RouteSpec>;
