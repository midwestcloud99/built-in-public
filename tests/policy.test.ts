import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { decide, decideRun, isApproving, permits, policyProblems, repaired, type Caller } from '../packages/security/policy.ts';
import { ACTIONS, ROLES } from '../packages/contracts/index.ts';
import { buildOpenApi } from '../packages/contracts/openapi.ts';
import { allRoutes } from '../modules/registry.ts';
import { limitPerKey } from '../apps/api/limit.ts';
import { POLICY } from '../fixtures/seed.ts';

const active = { version: 1, rules: POLICY };
const who: Caller = { actorId: 'a', role: 'operator', stopped: false }, idea = { id: 'i', proposerId: 'p', status: 'approved' };
test('missing, invalid and unknown policies deny', () => {
  assert.equal(decide(null, who, 'run.start', idea).reasonCode, 'policy_unavailable');
  for (const rules of [null, {}, 'allow', { ...POLICY, extra: true }, { ...POLICY, allow: { 'run.start': ['root'] } }]) assert.equal(decide({ version: 1, rules }, who, 'run.start', idea).reasonCode, 'policy_invalid');
  assert.equal(decide({ version: 1, rules: { ...POLICY, allow: { 'policy.activate': ['reviewer'] } } }, who, 'run.start', idea).reasonCode, 'role_not_permitted');
  assert.equal(decide({ version: 1, rules: { ...POLICY, allow: {} } }, who, 'run.start', idea).reasonCode, 'policy_invalid', 'nobody could ever replace it');
});
test('an action from a newer version grants nothing and locks nobody out', () => {
  const newer = { version: 1, rules: { ...POLICY, allow: { ...POLICY.allow, 'rocket.launch': ['operator'] } } };
  assert.equal(decide(newer, who, 'run.start', idea).allow, true); assert.equal((decide as Function)(newer, who, 'rocket.launch').allow, false);
  assert.match(policyProblems(newer.rules).join(), /does not know/, 'a new draft may not name it');
  const nobody = { version: 1, rules: { ...POLICY, allow: { 'policy.launch': ['reviewer'], 'run.start': ['operator'] } } };
  assert.equal(decide(nobody, who, 'run.start', idea).reasonCode, 'policy_invalid', 'a policy nobody could ever replace');
  assert.deepEqual([permits(nobody, { role: 'reviewer', stopped: false, action: 'policy.activate' }).allow, permits(nobody, { role: 'reviewer', stopped: false, action: 'policy.activate' }, false).allow, permits(nobody, { role: 'admin', stopped: false, action: 'policy.activate' }).allow], [true, false, false], 'only to restore an earlier one');
  for (const rules of [{ ...newer.rules, extra: true }, { ...newer.rules, allow: { ...newer.rules.allow, 'run.start': ['root'] } }]) assert.equal(decide({ version: 1, rules }, who, 'run.start', idea).reasonCode, 'policy_invalid');
});
test('constraints deny when the caller omits the facts', () => {
  assert.equal(decide(active, who, 'run.start', { ...idea, status: null }).reasonCode, 'initiative_not_approved');
  assert.equal(decide(active, { ...who, role: 'reviewer' }, 'initiative.approve', { ...idea, proposerId: null }).reasonCode, 'separation_of_duties');
  // The types prevent this; untyped code still gets a refusal.
  for (const facts of [[], [{}]]) for (const action of ['run.start', 'initiative.approve', 'membership.invite', 'membership.change'] as const) for (const role of ['admin', 'reviewer', 'operator'] as const)
    assert.equal((decide as Function)(active, { ...who, role }, action, ...facts).allow, false, action);
});
test('urgent work goes to the front of the line', async () => {
  const limited = limitPerKey(1, 5000), done: string[] = []; let free!: () => void;
  const first = limited('a', () => new Promise<void>(r => { free = r; }));
  const rest = ['one', 'stop', 'two', 'suspend'].map(n => limited('a', async () => { done.push(n); }, n.startsWith('s')));
  free(); await Promise.all([first, ...rest]); assert.deepEqual(done, ['stop', 'suspend', 'one', 'two']);
});
test('only admins manage people, even under an older policy that says otherwise', () => {
  const older = { version: 1, rules: { ...POLICY, allow: { ...POLICY.allow, 'membership.invite': ['admin', 'operator'] } } } as const;
  assert.deepEqual((['admin', 'operator'] as const).map(role => permits(older, { role, stopped: false, action: 'membership.invite' }).allow), [true, false]);
});
test('admins and operators never approve, whatever a policy says', () => {
  // Written by hand, and complete. A new action fails here until someone decides whether it says yes to other people's work. If it does and the rule misses it, widen isApproving().
  const approving = ['agent.activate', 'agent.approve_risk', 'approval.decide', 'initiative.approve', 'investment.approve', 'investment.decide', 'mapping.approve', 'model.approve', 'policy.activate', 'release.approve'] as const;
  const others = ['initiative.read', 'initiative.create', 'run.read', 'run.start', 'decision.read', 'membership.read', 'membership.invite', 'membership.accept', 'membership.change', 'membership.suspend', 'platform.stop', 'platform.resume', 'policy.read', 'policy.draft', 'data.read', 'data.import', 'mapping.propose', 'agent.read', 'agent.register', 'agent.suspend', 'document.read', 'library.read', 'document.manage', 'model.read', 'model.propose', 'model.withdraw', 'model.test', 'budget.set', 'release.read', 'release.propose', 'release.report', 'release.turn_down', 'approval.read', 'case.triage', 'case.record_queue', 'tool.call', 'model.call', 'investment.read', 'investment.propose'];
  assert.deepEqual([...ACTIONS].sort(), [...approving, ...others].sort(), 'every action is in one of the two lists'); assert.deepEqual(ACTIONS.filter(isApproving).sort(), [...approving]);
  for (const action of approving) {
    const loose = { version: 1, rules: { ...POLICY, allow: { ...POLICY.allow, [action]: ['admin', 'sponsor', 'reviewer', 'operator'] } } };
    assert.deepEqual(ROLES.filter(role => permits(loose, { role, stopped: false, action }).allow), ['sponsor', 'reviewer'], action);
    assert.deepEqual(policyProblems(loose.rules), [`Admins and operators may never approve, so they cannot have ${action}.`]);
    assert.deepEqual(policyProblems({ ...POLICY, allow: { ...POLICY.allow, [action]: ['sponsor', 'reviewer'] } }), [], 'a sponsor may have it');
    const fixed = repaired(loose.rules); assert.deepEqual([policyProblems(fixed.rules), fixed.added, fixed.removed], [[], [], [{ action, role: 'admin' }, { action, role: 'operator' }]]);
  }
  // Nobody left to activate a policy: it counts as unreadable, so a reviewer can restore one, and this one can be repaired.
  const stuck = { version: 1, rules: { ...POLICY, allow: { ...POLICY.allow, 'policy.activate': ['admin'] } } } as const;
  assert.deepEqual([permits(stuck, { role: 'admin', stopped: false, action: 'run.read' }).reasonCode, permits(stuck, { role: 'reviewer', stopped: false, action: 'policy.activate' }).allow, permits(stuck, { role: 'admin', stopped: false, action: 'policy.activate' }).allow], ['policy_invalid', true, false]);
  const fixed = repaired(stuck.rules); assert.deepEqual([policyProblems(fixed.rules), fixed.added], [[], [{ action: 'policy.activate', role: 'reviewer' }]]);
  // Nobody is given business approvals instead.
  assert.deepEqual((repaired({ ...POLICY, allow: { ...POLICY.allow, 'release.approve': ['admin'] } }).rules as typeof POLICY).allow['release.approve'], []);
});
test('an approved initiative and permitted role are allowed', () => assert.deepEqual(decide(active, who, 'run.start', idea), { allow: true, reasonCode: 'permitted', policyVersion: 1 }));
test('stopping refuses work, never the way out, and an unreadable switch counts as stopped', () => {
  for (const stopped of [true, null]) {
    assert.equal(decide(active, { ...who, stopped }, 'run.start', idea).reasonCode, 'platform_stopped');
    assert.equal(decideRun(active, { ...who, stopped }, idea, 'run.read').reasonCode, 'platform_stopped');
    assert.equal(decide(active, { ...who, stopped }, 'run.read').allow, true);
    for (const policy of [active, null, { version: 1, rules: 'unreadable' }]) {
      assert.equal(decide(policy, { ...who, role: 'admin', stopped }, 'membership.suspend', { id: 'b' }).allow, true);
      assert.equal(decide(policy, { ...who, role: 'admin', stopped }, 'platform.resume', { id: 't', stoppedBy: 'b' }).allow, true);
      assert.equal(decide(policy, { ...who, role: 'admin', stopped }, 'platform.resume', { id: 't', stoppedBy: 'a' }).reasonCode, 'separation_of_duties');
      assert.equal(decide(policy, { ...who, role: 'operator', stopped }, 'platform.stop', { id: 't' }).reasonCode, 'role_not_permitted');
    }
  }
  assert.equal(permits(active, { role: 'admin', stopped: false, action: 'membership.accept' }).allow, false, 'only an invited person accepts');
});
test('a column mapping is approved by someone else, and an unknown fact refuses', () => {
  const reviewer: Caller = { ...who, role: 'reviewer' }, mapping = { id: 'm', proposerId: 'b', status: 'proposed' };
  const reason = (f: Partial<Record<keyof typeof mapping, string | null>> = {}, by = reviewer, policy: typeof active = active) => decide(policy, by, 'mapping.approve', { ...mapping, ...f }).reasonCode;
  assert.equal(reason(), 'permitted');
  assert.equal(reason({ proposerId: 'a' }), 'separation_of_duties');
  assert.equal(reason({ proposerId: 'a' }, reviewer, { version: 1, rules: { ...POLICY, constraints: { ...POLICY.constraints, approverMustDifferFromProposer: false } } }), 'separation_of_duties', 'no setting turns this off');
  for (const f of ['id', 'proposerId', 'status'] as const) assert.equal(reason({ [f]: null }), 'facts_missing', f);
  for (const status of ['approved', 'replaced']) assert.equal(reason({ status }), 'not_awaiting_decision');
  assert.equal((decide as Function)(active, reviewer, 'mapping.approve').reasonCode, 'facts_missing');
  for (const action of ['data.import', 'mapping.propose', 'mapping.approve'] as const) assert.equal(permits(active, { role: 'operator', stopped: true, action }).allow, false, action);
  assert.equal(permits(active, { role: 'operator', stopped: true, action: 'data.read' }).allow, true);
});
test('a model is approved by someone else, one person may withdraw it, and an unknown fact refuses', () => {
  const reviewer: Caller = { ...who, role: 'reviewer' }, model = { id: 'm', proposerId: 'b', status: 'proposed' };
  const approve = (f: Partial<Record<keyof typeof model, string | null>> = {}) => decide(active, reviewer, 'model.approve', { ...model, ...f }).reasonCode, withdraw = (id: string | null, status: string | null) => decide(active, reviewer, 'model.withdraw', { id, status }).reasonCode;
  assert.equal(approve(), 'permitted'); assert.equal(approve({ proposerId: 'a' }), 'separation_of_duties');
  for (const f of ['id', 'proposerId', 'status'] as const) assert.equal(approve({ [f]: null }), 'facts_missing', f);
  for (const status of ['approved', 'withdrawn']) assert.equal(approve({ status }), 'not_awaiting_decision');
  assert.deepEqual([withdraw('m', 'proposed'), withdraw('m', 'approved'), withdraw('m', 'withdrawn'), withdraw('m', null), withdraw(null, 'approved')], ['permitted', 'permitted', 'already_withdrawn', 'facts_missing', 'facts_missing']);
  for (const action of ['model.approve', 'model.withdraw'] as const) assert.equal((decide as Function)(active, reviewer, action).reasonCode, 'facts_missing');
  for (const action of ['model.propose', 'model.test', 'budget.set'] as const) for (const role of ['auditor', 'reviewer', 'admin'] as const) assert.equal(permits(active, { role, stopped: false, action }).allow, false, `${role} ${action}`);
  assert.equal(permits(active, { role: 'operator', stopped: true, action: 'model.test' }).reasonCode, 'platform_stopped');
});
test('a release is approved by someone who did not work on it, and an unknown fact refuses', () => {
  const reviewer: Caller = { ...who, role: 'reviewer' }, facts = { id: 'r', status: 'proposed', author: 'b', contributors: ['b', 'c'], checksPassed: true, incompatible: false, stated: false, accepted: false };
  const approve = (f: object = {}, by = reviewer) => decide(active, by, 'release.approve', { ...facts, ...f }).reasonCode, down = (f: object = {}, by = reviewer) => decide(active, by, 'release.turn_down', { id: 'r', status: 'proposed', author: 'b', ...f }).reasonCode;
  assert.equal(approve(), 'permitted'); for (const f of [{ author: 'a' }, { contributors: ['b', 'a'] }]) assert.equal(approve(f), 'separation_of_duties');
  for (const f of Object.keys(facts)) assert.equal(approve({ [f]: null }), 'facts_missing', f);
  assert.deepEqual([approve({ checksPassed: false }), approve({ status: 'approved' }), approve({ incompatible: true, accepted: true }), approve({ incompatible: true, stated: true }), approve({ incompatible: true, stated: true, accepted: true })], ['checks_not_passed', 'not_awaiting_decision', 'breaking_not_stated', 'breaking_not_accepted', 'permitted']);
  assert.deepEqual([down(), down({}, who), down({ author: 'a' }, who), down({ status: 'approved' }), down({ author: null })], ['permitted', 'not_author', 'permitted', 'not_awaiting_decision', 'facts_missing']);
  assert.deepEqual(['proposed', 'approved', null].map(status => decide(active, who, 'release.report', { id: 'r', status }).reasonCode), ['permitted', 'not_awaiting_decision', 'facts_missing']);
  for (const action of ['release.report', 'release.approve', 'release.turn_down'] as const) assert.equal((decide as Function)(active, action === 'release.report' ? who : reviewer, action).reasonCode, 'facts_missing');
  for (const action of ['release.propose', 'release.report', 'release.approve', 'release.turn_down'] as const) for (const role of ['auditor', 'admin', 'sponsor'] as const) assert.equal(permits(active, { role, stopped: false, action }).allow, false, `${role} ${action}`);
  assert.equal(permits(active, { role: 'reviewer', stopped: false, action: 'release.propose' }).allow, false); assert.equal(permits(active, { role: 'operator', stopped: true, action: 'release.propose' }).reasonCode, 'platform_stopped');
});
test('committed OpenAPI file matches the contract', () => assert.deepEqual(JSON.parse(readFileSync(new URL('../packages/contracts/openapi.json', import.meta.url), 'utf8')), JSON.parse(JSON.stringify(buildOpenApi(allRoutes())))));
test('documents are read and managed only by roles on the access list, and an unknown fact refuses', () => {
  const reviewer: Caller = { ...who, role: 'reviewer' }, readers = ['reviewer', 'admin'];
  const read = (f: object = {}, by = reviewer) => decide(active, by, 'document.read', { id: 'd', audience: readers, classification: 'restricted', ...f }).reasonCode;
  assert.deepEqual([read(), read({}, who), read({ audience: ['operator'] }, { ...who, stopped: true })], ['permitted', 'not_found', 'permitted'], 'reading goes on while stopped');
  assert.deepEqual([read({ id: null }), read({ audience: null }), read({ classification: null }), read({ classification: 'secret' })], ['facts_missing', 'facts_missing', 'classification_unknown', 'classification_unknown']);
  const manage = (f: object = {}, by = reviewer) => decide(active, by, 'document.manage', { id: 'd', readers, next: readers, ...f }).reasonCode;
  assert.deepEqual([manage(), manage({ readers: ['admin'] }), manage({ next: ['admin'] }), manage({}, who), manage({}, { ...reviewer, stopped: true })], ['permitted', 'not_on_access_list', 'would_lose_access', 'role_not_permitted', 'platform_stopped']);
  for (const f of ['id', 'readers', 'next']) assert.equal(manage({ [f]: null }), 'facts_missing', f);
  for (const action of ['document.read', 'document.manage'] as const) assert.equal((decide as Function)(active, reviewer, action).reasonCode, 'facts_missing');
});
test('an agent does only what its entry covers, for someone who may, and an unknown fact refuses', () => {
  const step = { id: 'c', status: 'active', ownerActive: true, riskTier: 'R2', maxClassification: 'internal', classification: 'internal' };
  const model = (f: object = {}, by = who) => decide(active, by, 'model.call', { ...step, model: 'm', granted: ['m'], ...f }).reasonCode, tool = (f: object = {}, by = who) => decide(active, by, 'tool.call', { ...step, tool: 't', granted: ['t'], proposes: false, ...f }).reasonCode;
  for (const ask of [model, tool]) {
    assert.deepEqual([ask(), ask({ status: 'suspended' }), ask({ status: 'replaced' }), ask({ status: null }), ask({ ownerActive: false }), ask({ ownerActive: null })], ['permitted', ...Array(5).fill('agent_not_active')]);
    assert.deepEqual([ask({ riskTier: 'R1' }), ask({ riskTier: 'R3' }), ask({ riskTier: 'R4' }), ask({ riskTier: null })], ['permitted', ...Array(3).fill('risk_tier_not_permitted')]);
    assert.deepEqual([ask({ classification: null }), ask({ classification: 'secret' }), ask({ classification: 'restricted' }), ask({ classification: 'restricted', maxClassification: 'restricted' }), ask({ maxClassification: 'public' }), ask({ maxClassification: null })], ['classification_unknown', 'classification_unknown', ...Array(4).fill('classification_exceeds_grant')]);
    assert.deepEqual([ask({ id: null }), ask({ granted: null })], ['facts_missing', 'facts_missing']);
    for (const role of ['auditor', 'reviewer', 'admin', 'sponsor'] as const) assert.equal(ask({}, { ...who, role }), 'role_not_permitted', role);
    assert.equal(ask({}, { ...who, stopped: true }), 'platform_stopped');
  }
  assert.deepEqual([model({ model: 'other' }), model({ granted: [] }), model({ model: null }), tool({ tool: 'other' }), tool({ tool: null }), tool({ proposes: null })], ['model_not_granted', 'model_not_granted', 'model_not_granted', 'tool_not_granted', 'tool_not_granted', 'facts_missing']);
  assert.deepEqual([tool({ proposes: true }), tool({ proposes: true, riskTier: 'R1' })], ['permitted', 'risk_tier_not_permitted'], 'an R1 agent only reads');
  for (const action of ['model.call', 'tool.call'] as const) assert.equal((decide as Function)(active, who, action).reasonCode, 'facts_missing');
  for (const action of ['case.triage', 'case.record_queue'] as const) { for (const role of ['auditor', 'reviewer', 'admin', 'sponsor'] as const) assert.equal(permits(active, { role, stopped: false, action }).allow, false, `${role} ${action}`); assert.equal(permits(active, { role: 'operator', stopped: true, action }).reasonCode, 'platform_stopped'); }
});
