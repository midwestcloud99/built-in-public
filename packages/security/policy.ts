// Policy decision point. Default deny: anything missing, invalid or unlisted is refused.
// The rules and their order follow docs/governance. An action is added here together with its checks, never before them.
import { z } from 'zod';
import { ACTIONS, ROLES, type Action, type Role } from '../contracts/index.ts';

export const PolicyRules = z.strictObject({
  allow: z.partialRecord(z.enum(ACTIONS), z.array(z.enum(ROLES))),
  constraints: z.strictObject({ approverMustDifferFromProposer: z.boolean(), runRequiresApprovedInitiative: z.boolean() }),
});
/** The policy as this version of the code can use it. After a rollback it may name newer actions: they grant nothing here, and must not lock everyone out. Drafts are checked in full by policyProblems(). */
export function usableRules(rules: unknown): z.infer<typeof PolicyRules> | null {
  const allow = z.object({ allow: z.record(z.string(), z.unknown()) }).safeParse(rules).data?.allow;
  const usable = allow ? PolicyRules.safeParse({ ...(rules as object), allow: Object.fromEntries(Object.entries(allow).filter(([a]) => (ACTIONS as readonly string[]).includes(a))) }).data : null;
  // If nobody may activate a policy, this one could never be replaced. It counts as unreadable, so that a reviewer can restore an earlier one.
  return usable?.allow['policy.activate']?.some(r => !NEVER_APPROVE.includes(r)) ? usable : null;
}
/** Saying yes to someone else's work. New actions with such a name are covered without a change here. */
export const isApproving = (action: string) => /\.(approve|approve_risk|activate|decide)$/.test(action);
/** Admins decide who holds which role and operators do the work, so neither may also approve it (docs/governance). No policy can change that. */
export const NEVER_APPROVE: readonly Role[] = ['admin', 'operator'];
type Allow = z.infer<typeof PolicyRules>['allow'];
function withoutApprovers(allow: Allow): { allow: Allow; removed: { action: Action; role: Role }[] } {
  const removed = (Object.entries(allow) as [Action, Role[]][]).filter(([a]) => isApproving(a)).flatMap(([action, roles]) => roles.filter(r => NEVER_APPROVE.includes(r)).map(role => ({ action, role })));
  return { allow: Object.fromEntries(Object.entries(allow).map(([a, roles]) => [a, isApproving(a) ? roles.filter(r => !NEVER_APPROVE.includes(r)) : roles])), removed };
}
/** Actions a policy gives to someone that this version of the code does not know, as after going back to older code. */
export const unknownActions = (rules: unknown): string[] => Object.entries(z.object({ allow: z.record(z.string(), z.unknown()) }).safeParse(rules).data?.allow ?? {})
  .filter(([a, roles]) => !(ACTIONS as readonly string[]).includes(a) && !(Array.isArray(roles) && !roles.length)).map(([a]) => a).sort();
export type ActivePolicy = { version: number; rules: unknown } | null;
export type PolicyResult = { allow: boolean; /** Not yet: refused until another person decides something. */ review?: boolean; reasonCode: string; policyVersion: number | null };

type Known<T> = T | null; // null means the server does not know, which refuses
/** One step an agent is about to take on a record, for the caller. The agent's own facts come from the version named in the run, and `status` and `ownerActive` are read at that moment. */
type AgentStep = { id: Known<string>; status: Known<string>; ownerActive: Known<boolean>; riskTier: Known<string>; maxClassification: Known<string>; /** Of the record. */ classification: Known<string> };
/** Facts about the record that an action needs. Every one is required, so forgetting one does not compile. */
export type Facts = {
  'initiative.approve': { id: Known<string>; proposerId: Known<string>; status: Known<string> };
  'run.start': { id: Known<string>; proposerId: Known<string>; status: Known<string> };
  'membership.invite': { id: Known<string>; targetRole: Known<string> };
  'membership.accept': { id: Known<string>; boundTo: Known<string>; membership: Known<string>; expiresAt: Known<number>; now: Known<number>; used: Known<boolean>; revoked: Known<boolean> };
  'membership.change': { id: Known<string>; targetRole: Known<string> };
  'membership.suspend': { id: Known<string> };
  'platform.stop': { id: Known<string> };
  'platform.resume': { id: Known<string>; stoppedBy: Known<string> };
  'policy.draft': { id: Known<string> };
  'policy.activate': { id: Known<string>; author: Known<string>; valid: Known<boolean>; fixturesPassed: Known<boolean>; previouslyActive: Known<boolean> };
  'agent.register': { id: Known<string>; owner: Known<string>; ownerInOrganization: Known<boolean>; riskTier: Known<string>; stopConditions: Known<boolean> };
  'agent.approve_risk': { id: Known<string>; author: Known<string> };
  'agent.activate': { id: Known<string>; author: Known<string>; riskTier: Known<string>; evalPassed: Known<boolean>; limitationsStated: Known<boolean>; evalForVersion: Known<string>; independentRiskApproval: Known<boolean> };
  'agent.suspend': { id: Known<string> };
  'mapping.approve': { id: Known<string>; proposerId: Known<string>; status: Known<string> };
  /** `audience` is the document's access list. */
  'document.read': { id: Known<string>; audience: Known<readonly string[]>; classification: Known<string> };
  /** `readers` is the access list now, `next` the one after the change. */
  'document.manage': { id: Known<string>; readers: Known<readonly string[]>; next: Known<readonly string[]> };
  'model.approve': { id: Known<string>; proposerId: Known<string>; status: Known<string> };
  'model.withdraw': { id: Known<string>; status: Known<string> };
  'release.report': { id: Known<string>; status: Known<string> };
  /** `contributors` is the author and everyone who reported evidence. `incompatible` is whether the contract breaks callers, or might. */
  'release.approve': { id: Known<string>; status: Known<string>; author: Known<string>; contributors: Known<readonly string[]>; checksPassed: Known<boolean>; incompatible: Known<boolean>; stated: Known<boolean>; accepted: Known<boolean> };
  'release.turn_down': { id: Known<string>; status: Known<string>; author: Known<string> };
  'model.call': AgentStep & { model: Known<string>; granted: Known<readonly string[]> };
  /** `proposes` is whether the tool asks for a change to a record. */
  'tool.call': AgentStep & { tool: Known<string>; granted: Known<readonly string[]>; proposes: Known<boolean> };
  /** `authors` wrote what is proposed, such as the agent version that made it, or look after that agent. */
  'approval.decide': { id: Known<string>; requestedBy: Known<string>; authors: Known<readonly string[]>; expiresAt: Known<number>; now: Known<number>; decided: Known<boolean>; reason: Known<string> };
  /** An investment case, or a cost someone says was removed. */
  'investment.approve': { id: Known<string>; author: Known<string>; status: Known<string>; reason: Known<string> };
  /** `support` is what the published rules say about the chosen answer. */
  'investment.decide': { id: Known<string>; status: Known<string>; decision: Known<'scale' | 'redesign' | 'stop'>; /** The latest decision on this version. */ before: Known<'none' | 'scale' | 'redesign' | 'stop'>; support: Known<'supported' | 'evidence_missing' | 'rules_not_met' | 'nothing_funded'>; reason: Known<string> };
};
/** `role` is null only for an invited person. `stopped` is the switch; null means it could not be read. */
export type Caller = { actorId: string; role: Role | null; stopped: boolean | null };
export type FactsArg<A extends Action> = A extends keyof Facts ? [facts: Facts[A]] : [];

// These must work with no readable policy and while stopped, so their roles are fixed here and a policy cannot change them.
// Reading people, policies and agents is included: someone has to find what to suspend or restore.
const EMERGENCY: Partial<Record<Action, readonly Role[]>> = { 'membership.read': ['admin', 'reviewer', 'auditor'], 'membership.suspend': ['admin'], 'platform.stop': ['admin', 'reviewer'], 'platform.resume': ['admin', 'reviewer'], 'policy.read': ['admin', 'reviewer', 'auditor'],
  'agent.read': ROLES, 'agent.suspend': ['admin', 'reviewer', 'operator'] };
export const FIXED_ACTIONS = [...Object.keys(EMERGENCY), 'membership.accept'] as Action[];
/** Who may restore an earlier policy when none can be read. */
const RESTORERS: readonly Role[] = ['reviewer'];

/** Whether the role may use the action at all right now. decide() adds the facts about a particular record. `restoring` is whether the policy to activate was active before; until that is known, assume it was. */
export function permits(policy: ActivePolicy, req: Omit<Caller, 'actorId'> & { action: Action }, restoring = true): PolicyResult {
  const result = (allow: boolean, reasonCode: string) => ({ allow, reasonCode, policyVersion: policy?.version ?? null });
  const fixed = EMERGENCY[req.action];
  if (fixed) return req.role && fixed.includes(req.role) ? result(true, 'permitted') : result(false, 'role_not_permitted');
  const rules = policy && usableRules(policy.rules)?.allow, restore = !rules && restoring && req.action === 'policy.activate';
  if (!rules && !restore) return result(false, policy ? 'policy_invalid' : 'policy_unavailable');
  // Accepting an invitation is the one thing a person without a role may do, and nobody else may do it.
  const listed = req.action === 'membership.accept' ? req.role === null : !!req.role && (rules ? rules[req.action] : RESTORERS)?.includes(req.role);
  // Admin-only and never approving are checked here too, for a policy that became active before those rules existed.
  if (!listed || (ADMIN_ONLY.includes(req.action) && req.role !== 'admin') || (isApproving(req.action) && NEVER_APPROVE.includes(req.role!))) return result(false, 'role_not_permitted');
  return req.stopped !== false && !req.action.endsWith('.read') ? result(false, 'platform_stopped') : result(true, 'permitted');
}

const missing = (...values: unknown[]) => values.some(v => v === null || v === undefined || v === '');
const later = (time: unknown, now: unknown) => typeof time === 'number' && typeof now === 'number' && time > now;
type Constraints = z.infer<typeof PolicyRules>['constraints'];
/** The first problem found, or null. Runs after permits(), so the caller's role and the switch are already checked. */
const CHECKS: { [A in keyof Facts]: (f: Facts[A], who: Caller, on: Constraints | null) => string | null } = {
  'initiative.approve': (f, who, on) => missing(f.id) ? 'facts_missing' : on?.approverMustDifferFromProposer !== false && (missing(f.proposerId) || f.proposerId === who.actorId) ? 'separation_of_duties'
    : f.status !== 'proposed' ? 'not_awaiting_decision' : null,
  'run.start': (f, _who, on) => missing(f.id, f.proposerId) ? 'facts_missing' : on?.runRequiresApprovedInitiative !== false && f.status !== 'approved' ? 'initiative_not_approved' : null,
  'membership.invite': f => missing(f.id) ? 'facts_missing' : validRole(f.targetRole),
  'membership.accept': (f, who) => missing(f.id, f.used, f.revoked, f.now) ? 'facts_missing'
    : f.membership !== 'invited' || f.boundTo !== who.actorId || f.used !== false || f.revoked !== false || !(f.expiresAt !== null && f.now !== null && f.expiresAt > f.now) ? 'invitation_invalid' : null,
  'membership.change': (f, who) => missing(f.id) ? 'facts_missing' : f.id === who.actorId ? 'separation_of_duties' : validRole(f.targetRole),
  'membership.suspend': (f, who) => missing(f.id) ? 'facts_missing' : f.id === who.actorId ? 'separation_of_duties' : null,
  'platform.stop': f => missing(f.id) ? 'facts_missing' : null,
  'platform.resume': (f, who) => missing(f.id) ? 'facts_missing' : who.stopped === false ? 'not_stopped' : f.stoppedBy === who.actorId ? 'separation_of_duties'
    // Refusing everyone would lock the platform, so an admin may resume when nobody knows who stopped it.
    : missing(f.stoppedBy) && who.role !== 'admin' ? 'facts_missing' : null,
  'policy.draft': f => missing(f.id) ? 'facts_missing' : null,
  'policy.activate': (f, who) => missing(f.id, f.author) ? 'facts_missing' : f.author === who.actorId ? 'separation_of_duties' : f.valid !== true || f.fixturesPassed !== true ? 'policy_not_ready' : null,
  'agent.register': f => missing(f.id) ? 'facts_missing' : badTier(f.riskTier) ?? (missing(f.owner) || f.ownerInOrganization !== true || f.stopConditions !== true ? 'registration_incomplete' : null),
  'agent.approve_risk': (f, who) => missing(f.id, f.author) ? 'facts_missing' : f.author === who.actorId ? 'separation_of_duties' : null,
  'agent.activate': (f, who) => missing(f.id, f.author, f.independentRiskApproval) ? 'facts_missing' : f.author === who.actorId ? 'separation_of_duties' : badTier(f.riskTier)
    ?? (f.evalPassed !== true || f.limitationsStated !== true || f.evalForVersion !== f.id ? 'evaluation_missing' : f.riskTier === 'R3' && f.independentRiskApproval !== true ? NOT_YET : null),
  'agent.suspend': f => missing(f.id) ? 'facts_missing' : null,
  // Always a different person; no policy setting turns this off.
  'mapping.approve': (f, who) => missing(f.id, f.proposerId, f.status) ? 'facts_missing' : f.proposerId === who.actorId ? 'separation_of_duties' : f.status !== 'proposed' ? 'not_awaiting_decision' : null,
  // Someone not on the list gets the same answer as for a document that does not exist.
  'document.read': (f, who) => missing(f.id, f.audience) ? 'facts_missing' : !f.audience!.includes(who.role!) ? 'not_found' : !['public', 'internal', 'restricted'].includes(f.classification!) ? 'classification_unknown' : null,
  // Nobody manages a document they may not read, so managing never opens one. Keeping their own role on the list means someone can still manage it.
  'document.manage': (f, who) => missing(f.id, f.readers, f.next) ? 'facts_missing' : !f.readers!.includes(who.role!) ? 'not_on_access_list' : !f.next!.includes(who.role!) ? 'would_lose_access' : null,
  'model.approve': (f, who) => missing(f.id, f.proposerId, f.status) ? 'facts_missing' : f.proposerId === who.actorId ? 'separation_of_duties' : f.status !== 'proposed' ? 'not_awaiting_decision' : null,
  // One person may take a model out of use. Putting it back needs a new proposal and two people.
  'model.withdraw': f => missing(f.id, f.status) ? 'facts_missing' : f.status !== 'proposed' && f.status !== 'approved' ? 'already_withdrawn' : null,
  'release.report': f => missing(f.id, f.status) ? 'facts_missing' : f.status !== 'proposed' ? 'not_awaiting_decision' : null,
  // Reporting evidence is part of the work, so whoever did it cannot approve on the strength of it.
  'release.approve': (f, who) => missing(f.id, f.status, f.author, f.contributors, f.checksPassed, f.incompatible, f.stated, f.accepted) ? 'facts_missing' : f.author === who.actorId || f.contributors!.includes(who.actorId) ? 'separation_of_duties'
    : f.status !== 'proposed' ? 'not_awaiting_decision' : f.checksPassed !== true ? 'checks_not_passed' : f.incompatible === false ? null : f.stated !== true ? 'breaking_not_stated' : f.accepted !== true ? 'breaking_not_accepted' : null,
  // An operator may take back their own candidate, not someone else's.
  'release.turn_down': (f, who) => missing(f.id, f.status, f.author) ? 'facts_missing' : f.status !== 'proposed' ? 'not_awaiting_decision' : who.role !== 'reviewer' && f.author !== who.actorId ? 'not_author' : null,
  // The caller is the person the agent acts for, so an agent can never do more than they may.
  'model.call': f => missing(f.id, f.granted) ? 'facts_missing' : agentProblem(f) ?? (!f.granted!.includes(f.model!) ? 'model_not_granted' : null),
  'tool.call': f => missing(f.id, f.granted, f.proposes) ? 'facts_missing' : agentProblem(f) ?? (f.proposes && f.riskTier === 'R1' ? 'risk_tier_not_permitted' : !f.granted!.includes(f.tool!) ? 'tool_not_granted' : null),
  // Always a different person; no policy setting turns this off.
  'approval.decide': (f, who) => missing(f.id, f.requestedBy, f.authors, f.now, f.decided) ? 'facts_missing' : f.requestedBy === who.actorId || f.authors!.includes(who.actorId) ? 'separation_of_duties'
    : !later(f.expiresAt, f.now) ? 'approval_expired' : f.decided !== false ? 'approval_used' : !f.reason?.trim() ? 'reason_required' : null,
  // Always a different person; no policy setting turns this off.
  'investment.approve': (f, who) => missing(f.id, f.author, f.status) ? 'facts_missing' : f.author === who.actorId ? 'separation_of_duties' : f.status !== 'proposed' ? 'not_awaiting_decision' : !f.reason?.trim() ? 'reason_required' : null,
  // The sponsor owns the decision, but cannot choose an answer that the published rules do not support.
  // Whoever decided to go on can still stop. Any other change of mind needs a new version, which someone else has to approve.
  'investment.decide': f => missing(f.id, f.status, f.decision, f.before, f.support) ? 'facts_missing' : f.before !== 'none' && (f.decision !== 'stop' || f.before === 'stop') ? 'not_awaiting_decision' : f.status !== 'approved' ? 'case_not_approved' : f.support !== 'supported' ? f.support : !f.reason?.trim() ? 'reason_required' : null,
};
const LEVELS = ['public', 'internal', 'restricted'];
/** The same for every step, in the specified order (docs/governance/reference.ts). R3 agents may be registered, but nothing they do is permitted yet. Restricted records always go to a person. */
function agentProblem(f: AgentStep): string | null {
  if (f.status !== 'active' || f.ownerActive !== true) return 'agent_not_active';
  if (f.riskTier !== 'R1' && f.riskTier !== 'R2') return 'risk_tier_not_permitted';
  const level = LEVELS.indexOf(f.classification!);
  return level < 0 ? 'classification_unknown' : f.classification === 'restricted' || level > LEVELS.indexOf(f.maxClassification!) ? 'classification_exceeds_grant' : null;
}
/** R4 is prohibited, and a tier nobody defined counts as R4. */
const badTier = (tier: unknown) => ['R1', 'R2', 'R3'].includes(tier as string) ? null : 'risk_tier_not_permitted';
/** The reason of an agent's release that means "not yet" instead of "no". */
const NOT_YET = 'risk_approval_required';
const validRole = (role: unknown) => (ROLES as readonly unknown[]).includes(role) ? null : 'invalid_role';

export function decide<A extends Action>(policy: ActivePolicy, who: Caller, action: A, ...[facts]: FactsArg<A> | []): PolicyResult {
  if (!who.actorId) return { allow: false, reasonCode: 'not_authenticated', policyVersion: null };
  const role = permits(policy, { ...who, action }, (facts as Partial<Facts['policy.activate']> | undefined)?.previouslyActive === true);
  const check = CHECKS[action as keyof Facts] as ((f: unknown, who: Caller, on: Constraints | null) => string | null) | undefined;
  if (!role.allow || !check) return role;
  const reasonCode = facts ? check(facts, who, usableRules(policy?.rules)?.constraints ?? null) : 'facts_missing';
  return reasonCode ? { ...role, allow: false, reasonCode, ...(reasonCode === NOT_YET ? { review: true } : {}) } : role;
}

/** A run needs run.start on an approved initiative, and also the action its task declares. */
export function decideRun(policy: ActivePolicy, who: Caller, initiative: Facts['run.start'], taskAction: Action): PolicyResult & { action: Action } {
  const start = decide(policy, who, 'run.start', initiative);
  // A task action that needs facts of its own is refused here until runs can supply them.
  return !start.allow || taskAction === 'run.start' ? { ...start, action: 'run.start' } : { ...decide(policy, who, taskAction, ...([] as [])), action: taskAction };
}

/** A change about to be saved, and what a person approved. Times are in seconds. Unknown facts refuse; `agentVersion` is null when no agent is involved. */
export type ChangeFacts = {
  tenant: Known<string>; action: string; /** Its name in the task: several changes may use the same action. */ change: Known<string>; recordId: Known<string>; revision: Known<string | number>; payloadHash: Known<string>; /** The text shown to the approver, or null if there is none. */ source: string | null; requestedBy: Known<string>; agentVersion: string | null; /** Its version is active and has an owner. True when no agent is involved. */ agentReady: Known<boolean>; /** Who may not have approved it, besides the requester. */ authors: Known<readonly string[]>;
  policyVersion: Known<number>; receiptExists: Known<boolean>; cancelled: Known<boolean>; now: Known<number>;
  approval: null | { /** Why it ended without being used, such as a rejection. */ ended?: string | null; tenant: Known<string>; action: Known<string>; change: Known<string>; recordId: Known<string>; revision: Known<string | number>; payloadHash: Known<string>; source: string | null; requestedBy: Known<string>; agentVersion: string | null; policyVersion: Known<number>;
    approver: Known<string>; approverActive: Known<boolean>; /** The role now, not when it was approved. */ approverRole: Known<Role>; issuedAt: Known<number>; expiresAt: Known<number>; used: Known<boolean> };
};
export const APPROVAL_SECONDS = 1800;
/** The first reason an approval does not cover this change, or null. `approval_required` means not yet: nobody has been asked. */
export function approvalProblem(policy: ActivePolicy, f: ChangeFacts): string | null {
  const a = f.approval;
  if (missing(f.tenant, f.change, f.recordId, f.revision, f.payloadHash, f.requestedBy, f.authors, f.policyVersion, f.receiptExists, f.cancelled, f.now) || f.agentVersion === undefined || f.source === undefined) return 'facts_missing';
  if (f.agentReady !== true) return 'agent_not_active';
  if (f.receiptExists) return 'already_recorded';
  if (f.cancelled) return 'run_cancelled';
  if (!a) return 'approval_required';
  if (a.ended) return a.ended;
  if (missing(a.approver)) return 'approval_revoked';
  if (a.approver === f.requestedBy || f.authors!.includes(a.approver!)) return 'separation_of_duties';
  if (a.approverActive !== true || !permits(policy, { role: a.approverRole ?? null, stopped: false, action: 'approval.decide' }).allow) return 'approval_revoked';
  if (a.used !== false) return 'approval_used';
  if (!later(a.expiresAt, f.now)) return 'approval_expired';
  if (typeof a.issuedAt !== 'number' || a.issuedAt > f.now!) return 'approval_not_yet_valid';
  if (a.expiresAt! - a.issuedAt > APPROVAL_SECONDS) return 'approval_too_long';
  return (['tenant', 'action', 'change', 'recordId', 'requestedBy', 'payloadHash', 'source', 'revision', 'agentVersion', 'policyVersion'] as const).some(k => a[k] !== f[k]) ? 'approval_mismatch' : null;
}
/** Whether this person may make this change now. Asked before anyone is asked to approve, and again in the transaction that saves it. */
export function decideChange(policy: ActivePolicy, who: Caller, action: Action, facts: Omit<ChangeFacts, 'action' | 'policyVersion'>): PolicyResult {
  const role = decide(policy, who, action, ...([] as [])), reasonCode = role.allow ? approvalProblem(policy, { ...facts, action, policyVersion: role.policyVersion }) : null;
  return reasonCode ? { ...role, allow: false, reasonCode, ...(reasonCode === 'approval_required' ? { review: true } : {}) } : role;
}

/** Whoever holds these can make anyone an admin, themselves included. So they stay with admins, and an active admin always exists. */
export const ADMIN_ONLY: readonly Action[] = ['membership.invite', 'membership.change'];
/** What someone must hold to run or repair the platform, and who holds it by default. */
const REQUIRED: Partial<Record<Action, Role[]>> = { 'membership.invite': ['admin'], 'membership.change': ['admin'], 'policy.draft': ['admin'], 'policy.activate': ['reviewer'] };
type Right = { action: Action; role: Role };
/** Adds the required actions a policy from an older platform version has never heard of, and takes approving away from admins and operators. An action it lists for nobody is a choice, and stays. */
export function repaired(rules: unknown): { rules: unknown; added: Right[]; removed: Right[] } {
  const parsed = PolicyRules.safeParse(rules);
  if (!parsed.success) return { rules, added: [], removed: [] };
  const { allow, removed } = withoutApprovers(parsed.data.allow);
  // Taking the last role away was not the policy's choice, so what the platform needs gets its default role.
  const missing = (Object.entries(REQUIRED) as [Action, Role[]][]).filter(([a]) => !(a in allow) || (!allow[a]!.length && removed.some(r => r.action === a)));
  return { rules: { ...parsed.data, allow: { ...allow, ...Object.fromEntries(missing) } }, removed, added: missing.flatMap(([action, roles]) => roles.map(role => ({ action, role }))) };
}
/** What a policy must pass before it can become active. An empty list means it passed. */
export function policyProblems(rules: unknown): string[] {
  const parsed = PolicyRules.safeParse(rules);
  if (!parsed.success) return ['It names an action or role this version of the platform does not know, or is damaged.'];
  const { allow, constraints } = parsed.data, listed = Object.keys(allow) as Action[];
  const problems = listed.filter(a => FIXED_ACTIONS.includes(a)).map(a => `${a} has fixed roles and cannot be set by a policy.`);
  problems.push(...listed.filter(a => !a.endsWith('.read') && allow[a]!.includes('auditor')).map(a => `Auditors may only read, so they cannot have ${a}.`));
  problems.push(...ADMIN_ONLY.filter(a => allow[a]?.some(r => r !== 'admin')).map(a => `Only admins may have ${a}, because it can make anyone an admin.`));
  problems.push(...listed.filter(a => isApproving(a) && allow[a]!.some(r => NEVER_APPROVE.includes(r))).map(a => `Admins and operators may never approve, so they cannot have ${a}.`));
  problems.push(...(Object.keys(REQUIRED) as Action[]).filter(a => !allow[a]?.length).map(a => `Nobody could use ${a}, which is needed to run or repair the platform.`));
  if (!allow['decision.read']?.includes('auditor')) problems.push('Auditors must be able to read decisions.');
  if (!constraints.approverMustDifferFromProposer || !constraints.runRequiresApprovedInitiative) problems.push('Both approval safeguards must stay on.');
  return problems;
}
