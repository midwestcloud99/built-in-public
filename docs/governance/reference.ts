// The rules as an ordered list. This is a specification used to check the cases, not runtime code.
// The first rule that answers wins. If none does, the request is allowed.
type Q = Record<string, any>;
type Rule = [name: string, test: (q: Q) => string | false | null | undefined];
const ROLES = ['admin', 'sponsor', 'reviewer', 'operator', 'auditor'];
export const MAY: Record<string, string[]> = {
  'initiative.approve': ['reviewer', 'sponsor'], 'run.start': ['operator'], 'membership.invite': ['admin'], 'membership.change': ['admin'], 'membership.suspend': ['admin'],
  'document.read': ROLES, 'agent.register': ['sponsor', 'operator'], 'agent.activate': ['reviewer'], 'agent.suspend': ['admin', 'reviewer', 'operator'],
  'policy.draft': ['admin'], 'policy.activate': ['reviewer'], 'platform.stop': ['admin', 'reviewer'], 'platform.resume': ['admin', 'reviewer'], 'decision.read': ['admin', 'reviewer', 'auditor'],
  'approval.decide': ['reviewer'], 'exception.request': ['operator', 'sponsor'], 'exception.grant': ['reviewer'], 'access.review': ['reviewer', 'admin'],
};
const EMERGENCY = ['membership.suspend', 'agent.suspend', 'platform.stop', 'platform.resume'];
const WHILE_STOPPED = [...EMERGENCY, 'decision.read', 'document.read'];
const AGENT_ACTIONS = ['model.call', 'tool.call', 'case.record_queue'];
const is = (...actions: string[]) => (q: Q) => actions.includes(q.action);
const withoutPolicy = (q: Q) => EMERGENCY.includes(q.action) || (q.action === 'policy.activate' && q.resource.previouslyActive);
const byAgent = is(...AGENT_ACTIONS), exception = is('exception.grant', 'exception.request'), recording = is('case.record_queue');

const LEVELS = ['public', 'internal', 'restricted'];
const blank = (v: unknown) => typeof v !== 'string' || !v.trim();
const later = (q: Q, at: unknown) => typeof at === 'number' && at > q.environment.now;
/** Facts each action needs that no rule below would otherwise refuse when they are unknown, missing or empty. */
const FACTS: Record<string, string[]> = {
  'initiative.approve': ['resource.id'], 'run.start': ['resource.id', 'resource.proposer'], 'membership.accept': ['resource.id', 'resource.used', 'resource.revoked'],
  'membership.invite': ['resource.id'], 'membership.change': ['resource.id'], 'membership.suspend': ['resource.id'], 'access.review': ['resource.id'], 'document.read': ['resource.id', 'resource.audience'],
  'agent.register': ['resource.id'], 'agent.suspend': ['resource.id'], 'agent.activate': ['resource.id', 'resource.author', 'resource.independentRiskApproval'],
  'policy.draft': ['resource.id'], 'policy.activate': ['resource.id', 'resource.author'], 'platform.stop': ['resource.id'], 'platform.resume': ['resource.id'], 'decision.read': ['resource.id'],
  'approval.decide': ['resource.id', 'resource.requestedBy', 'resource.decided'], 'exception.request': ['resource.id', 'resource.control'], 'exception.grant': ['resource.id', 'resource.requester', 'resource.control'],
  'model.call': ['agent', 'delegator', 'model', 'budget', 'resource.id', 'resource.revision', 'budget.requested', 'model.location'], 'tool.call': ['agent', 'delegator', 'tool', 'resource.id', 'resource.revision'],
  'case.record_queue': ['agent', 'delegator', 'resource.id', 'resource.revision', 'payloadHash', 'receiptExists', 'cancelled'],
};
const at = (q: Q, path: string) => path.split('.').reduce((o: any, k) => o?.[k], q);

export const rules = (critical: Map<string, boolean>): Rule[] => [
  ['time is known', q => typeof q.environment?.now !== 'number' && 'facts_missing'],
  ['has an identity', q => (!q.actor || !q.actor.id || !q.actor.tenant || !['user', 'agent'].includes(q.actor.type)) && 'not_authenticated'],
  ['session is current', q => !later(q, q.actor.sessionExpiresAt) && 'not_authenticated'],
  ['membership is active', q => !(q.actor.membership === 'active' || (q.action === 'membership.accept' && q.actor.membership === 'invited')) && 'not_authenticated'],
  ['same organization', q => q.resource?.tenant !== q.actor.tenant && 'not_found'],
  ['policy exists', q => !q.policy && !withoutPolicy(q) && 'policy_unavailable'],
  ['policy is readable', q => q.policy && !(q.policy.readable && typeof q.policy.version === 'number') && !withoutPolicy(q) && 'policy_invalid'],
  ['policy is active', q => q.policy && q.policy.status !== 'active' && !withoutPolicy(q) && 'policy_invalid'],
  ['people and agents keep to their own actions', q => q.actor.type !== (byAgent(q) ? 'agent' : 'user') && 'role_not_permitted'],
  ['role may act', q => !byAgent(q) && q.action !== 'membership.accept' && !MAY[q.action]?.includes(q.actor.role) && 'role_not_permitted'],
  ['stop switch', q => q.environment.killSwitch !== false && !WHILE_STOPPED.includes(q.action) && 'platform_stopped'],
  ['facts are known', q => FACTS[q.action]!.some(path => at(q, path) == null || at(q, path) === '') && 'facts_missing'],
  ['agent is the caller', q => byAgent(q) && q.agent.id !== q.actor.id && 'agent_mismatch'],
  ['acts for the named person', q => byAgent(q) && q.actor.onBehalfOf !== q.delegator.id && 'delegator_not_permitted'],
  ['agent is active', q => byAgent(q) && q.agent.status !== 'active' && 'agent_not_active'],
  ['agent has an owner', q => byAgent(q) && !q.agent.ownerActive && 'agent_not_active'],
  ['agent passed evaluation', q => byAgent(q) && !q.agent.evalPassed && 'agent_not_active'],
  ['agent version is certified', q => byAgent(q) && q.agent.version !== q.agent.certifiedVersion && 'agent_version_not_active'],
  ['agent tier is permitted', q => byAgent(q) && !['R1', 'R2'].includes(q.agent.riskTier) && 'risk_tier_not_permitted'],
  ['reading agents cannot record', q => recording(q) && q.agent.riskTier === 'R1' && 'risk_tier_not_permitted'],
  ['delegator is a person', q => byAgent(q) && q.delegator.type !== 'user' && 'delegator_not_permitted'],
  ['delegator is active', q => byAgent(q) && q.delegator.membership !== 'active' && 'delegation_revoked'],
  ['delegator is in the organization', q => byAgent(q) && q.delegator.tenant !== q.actor.tenant && 'delegator_not_permitted'],
  ['delegator role', q => byAgent(q) && q.delegator.role !== 'operator' && 'delegator_not_permitted'],
  ['document audience', q => q.action === 'document.read' && !q.resource.audience.includes(q.actor.role) && 'not_found'],
  ['classification is known', q => (byAgent(q) || q.action === 'document.read') && !LEVELS.includes(q.resource.classification) && 'classification_unknown'],
  ['classification is granted', q => byAgent(q) && !(LEVELS.indexOf(q.resource.classification) <= LEVELS.indexOf(q.agent.maxClassification)) && 'classification_exceeds_grant'],
  ['restricted records go to a person', q => byAgent(q) && q.resource.classification === 'restricted' && 'classification_exceeds_grant'],
  ['model is granted', q => q.model && !q.agent.models?.includes(q.model.id) && 'model_not_granted'],
  ['model is approved', q => q.model && !q.model.approved && 'model_not_approved'],
  ['model location is known', q => q.model && !['local', 'private', 'hosted'].includes(q.model.location) && 'model_not_approved'],
  ['fallback is not wider', q => q.model?.fallbackFrom && !['local', q.model.fallbackFrom].includes(q.model.location) && 'fallback_wider_than_original'],
  ['budget is known', q => q.budget && typeof q.budget.remaining !== 'number' && 'budget_exhausted'],
  ['budget request is positive', q => q.budget && !(q.budget.requested > 0) && 'invalid_arguments'],
  ['budget is enough', q => q.budget && q.budget.requested > q.budget.remaining && 'budget_exhausted'],
  ['tool is granted', q => q.tool && !q.agent.tools?.includes(q.tool.id) && 'tool_not_granted'],
  ['tool arguments', q => q.tool && !q.tool.argsValid && 'invalid_arguments'],
  ['tool destination', q => q.tool && q.tool.destination !== 'internal' && 'destination_not_allowed'],
  ['initiative proposer differs', q => q.action === 'initiative.approve' && (!q.resource.proposer || q.resource.proposer === q.actor.id) && 'separation_of_duties'],
  ['initiative awaits a decision', q => q.action === 'initiative.approve' && q.resource.status !== 'proposed' && 'not_awaiting_decision'],
  ['initiative is approved', q => q.action === 'run.start' && q.resource.status !== 'approved' && 'initiative_not_approved'],
  ['only a new person accepts', q => q.action === 'membership.accept' && q.actor.membership !== 'invited' && 'invitation_invalid'],
  ['invitation is current', q => q.action === 'membership.accept' && !later(q, q.resource.expiresAt) && 'invitation_invalid'],
  ['invitation is unused', q => q.action === 'membership.accept' && q.resource.used && 'invitation_invalid'],
  ['invitation stands', q => q.action === 'membership.accept' && q.resource.revoked && 'invitation_invalid'],
  ['invitation is theirs', q => q.action === 'membership.accept' && q.resource.boundTo !== q.actor.id && 'invitation_invalid'],
  ['not their own access', q => is('membership.change', 'membership.suspend', 'access.review')(q) && q.resource.id === q.actor.id && 'separation_of_duties'],
  ['role exists', q => is('membership.change', 'membership.invite')(q) && !ROLES.includes(q.resource.targetRole) && 'invalid_role'],
  ['not their own work', q => is('agent.activate', 'policy.activate')(q) && q.resource.author === q.actor.id && 'separation_of_duties'],
  ['policy validates', q => q.action === 'policy.activate' && !q.resource.valid && 'policy_not_ready'],
  ['policy is tested', q => q.action === 'policy.activate' && !q.resource.fixturesPassed && 'policy_not_ready'],
  ['only a stopped platform resumes', q => q.action === 'platform.resume' && q.environment.killSwitch === false && 'not_stopped'],
  ['someone else resumes', q => q.action === 'platform.resume' && q.resource.stoppedBy === q.actor.id && 'separation_of_duties'],
  // Refusing everyone would lock the platform, so an admin may resume when nobody knows who stopped it.
  ['unknown stop needs an admin', q => q.action === 'platform.resume' && !q.resource.stoppedBy && q.actor.role !== 'admin' && 'facts_missing'],
  ['registered tier', q => is('agent.register', 'agent.activate')(q) && !['R1', 'R2', 'R3'].includes(q.resource.riskTier) && 'risk_tier_not_permitted'],
  ['registered owner', q => q.action === 'agent.register' && (!q.resource.owner || q.resource.ownerTenant !== q.actor.tenant) && 'registration_incomplete'],
  ['registered stop conditions', q => q.action === 'agent.register' && !q.resource.stopConditions && 'registration_incomplete'],
  ['release was evaluated', q => q.action === 'agent.activate' && !q.resource.evalPassed && 'evaluation_missing'],
  ['evaluation states its limits', q => q.action === 'agent.activate' && !q.resource.limitationsStated && 'evaluation_missing'],
  ['evaluation matches release', q => q.action === 'agent.activate' && q.resource.evalForVersion !== q.resource.id && 'evaluation_missing'],
  ['R3 needs risk approval', q => q.action === 'agent.activate' && q.resource.riskTier === 'R3' && !q.resource.independentRiskApproval && 'review:risk_approval_required'],
  ['exception requester differs', q => q.action === 'exception.grant' && q.resource.requester === q.actor.id && 'separation_of_duties'],
  ['exception control exists', q => exception(q) && !critical.has(q.resource.control) && 'control_unknown'],
  ['exception control is not critical', q => exception(q) && critical.get(q.resource.control) && 'control_not_excusable'],
  ['exception has an owner', q => exception(q) && blank(q.resource.owner) && 'exception_incomplete'],
  ['exception has a reason', q => exception(q) && blank(q.resource.reason) && 'exception_incomplete'],
  ['exception ends later', q => exception(q) && !later(q, q.resource.expiresAt) && 'exception_incomplete'],
  ['decider is not the requester', q => q.action === 'approval.decide' && q.resource.requestedBy === q.actor.id && 'separation_of_duties'],
  ['request is current', q => q.action === 'approval.decide' && !later(q, q.resource.expiresAt) && 'approval_expired'],
  ['request is undecided', q => q.action === 'approval.decide' && q.resource.decided && 'approval_used'],
  ['decision has a reason', q => q.action === 'approval.decide' && blank(q.resource.reason) && 'reason_required'],
  ['not recorded before', q => recording(q) && q.receiptExists && 'already_recorded'],
  ['run stands', q => recording(q) && q.cancelled && 'run_cancelled'],
  ['has an approval', q => recording(q) && !q.approval && 'review:approval_required'],
  ['approver is known', q => recording(q) && !q.approval.approver && 'approval_revoked'],
  ['approver is not the requester', q => recording(q) && q.approval.approver === q.delegator.id && 'separation_of_duties'],
  ['approver is not the agent', q => recording(q) && q.approval.approver === q.actor.id && 'separation_of_duties'],
  ['approver is active', q => recording(q) && !q.approval.approverActive && 'approval_revoked'],
  ['approver role', q => recording(q) && !MAY['approval.decide']!.includes(q.approval.approverRole) && 'approval_revoked'],
  ['approval is unused', q => recording(q) && q.approval.used !== false && 'approval_used'],
  ['approval is current', q => recording(q) && !later(q, q.approval.expiresAt) && 'approval_expired'],
  ['approval has been issued', q => recording(q) && !(typeof q.approval.issuedAt === 'number' && q.approval.issuedAt <= q.environment.now) && 'approval_not_yet_valid'],
  ['approval is short', q => recording(q) && q.approval.expiresAt - q.approval.issuedAt > 1800 && 'approval_too_long'],
  ...([['organization', q => q.approval.tenant !== q.actor.tenant], ['action', q => q.approval.action !== q.action], ['record', q => q.approval.resourceId !== q.resource.id],
    ['requester', q => q.approval.requestedBy !== q.delegator.id], ['payload', q => q.approval.payloadHash !== q.payloadHash], ['revision', q => q.approval.resourceRevision !== q.resource.revision],
    ['agent version', q => q.approval.agentVersion !== q.agent.version], ['policy version', q => q.approval.policyVersion !== q.policy.version],
  ] as [string, (q: Q) => boolean][]).map(([name, differs]): Rule => [`approval matches ${name}`, q => recording(q) && differs(q) && 'approval_mismatch']),
];
export function answer(list: Rule[], q: Q): [outcome: string, reason: string] {
  for (const [, test] of list) {
    const found = test(q);
    if (found) return found.startsWith('review:') ? ['review', found.slice(7)] : ['deny', found];
  }
  return ['allow', 'permitted'];
}
