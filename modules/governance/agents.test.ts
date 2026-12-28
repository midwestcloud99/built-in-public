import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { HARBOR, NORTHLINE } from '../../fixtures/seed.ts';
import { openTestApi } from '../../tests/support.ts';
import { agentHash } from './agents.ts';
import type { AgentsT, AgentSpecT } from './contract.ts';

let t: Awaited<ReturnType<typeof openTestApi>>, n = 0;
const G = '/modules/governance', id = (role: string) => NORTHLINE.users.find(u => u.role === role)!.id;
const SPEC: AgentSpecT = { purpose: 'Suggests a queue for a service case', instructions: 'Read one case. Propose one queue or pass it on.', riskTier: 'R2', models: ['local-small'], tools: ['case.read', 'queue.propose'], maxClassification: 'internal',
  budgetCents: 50, memoryDays: 0, stopConditions: 'After 5 steps, or when unsure.', suite: { name: 'Triage development set', criticalCases: 5, qualityCases: 31, qualityNeeded: 28 } };
const GOOD = { criticalPassed: 5, qualityPassed: 28, limitations: 'Fictional cases only.', evidence: 'Run notes in the repository' };
const decisions = async (r: Reply) => (await t.owner.query("SELECT action || ' ' || outcome || ' ' || reason_code AS d FROM policy_decision WHERE correlation_id=$1", [r.correlationId])).rows.map(x => x.d);
type Reply = Awaited<ReturnType<typeof t.call>>;
const refused = async (r: Reply, status: number, reason: string, action: string, outcome = 'deny') => { assert.deepEqual([r.status, r.reason], [status, reason]); assert.deepEqual(await decisions(r), [`${action} ${outcome} ${reason}`]); };
const register = (cookie: string, spec: Partial<AgentSpecT> = {}, name = `agent-${++n}`) => t.call(cookie, 'POST', `${G}/agents`, { name, spec: { ...SPEC, ...spec } });
const evaluate = (cookie: string, v: string, r: Partial<typeof GOOD> = {}) => t.call(cookie, 'POST', `${G}/agent-versions/${v}/evaluations`, { ...GOOD, ...r });
const activeNow = async (v: string) => (await t.owner.query("SELECT a.id FROM agent_version a JOIN agent_version v ON v.agent_id = a.agent_id WHERE v.id=$1 AND a.status='active'", [v])).rows[0]?.id ?? null;
/** Names the version active now, unless the test says what the person was shown. */
const release = async (cookie: string, v: string, evaluationId: string | null, what = 'activate', replaces?: string | null) => t.call(cookie, 'POST', `${G}/agent-versions/${v}/${what}`, { evaluationId, ...(what === 'activate' ? { replaces: replaces === undefined ? await activeNow(v) : replaces } : {}) });
const list = async (cookie: string) => (await t.call(cookie, 'GET', `${G}/agents`)).body as AgentsT;
/** A second reviewer, whose previous role comes back afterwards. */
async function asSecondReviewer<T>(work: (cookie: string) => Promise<T>) {
  await t.owner.query("UPDATE membership SET role='reviewer' WHERE user_id=$1", [id('sponsor')]);
  try { return await work(await t.as('sponsor')); } finally { await t.owner.query("UPDATE membership SET role='sponsor' WHERE user_id=$1", [id('sponsor')]); }
}
async function activeAgent() {
  const operator = await t.as('operator'), made = (await register(operator)).body, e = (await evaluate(operator, made.id)).body.id;
  assert.equal((await release(await t.as('reviewer'), made.id, e)).status, 200);
  return made as { agentId: string; id: string };
}
const statuses = async (agent: string) => (await list(await t.as('auditor'))).items.find(a => a.id === agent)!.versions.map(v => `${v.version} ${v.status}`);
before(async () => { t = await openTestApi(); });
after(() => t?.close());

test('an agent is registered, tested, activated by someone else, replaced and suspended', async () => {
  const operator = await t.as('operator'), reviewer = await t.as('reviewer'), made = await register(operator, {}, 'triage-agent');
  assert.equal(made.status, 201); assert.deepEqual(await decisions(made), ['agent.register allow permitted']);
  const e = await evaluate(operator, made.body.id); assert.deepEqual([e.status, e.body.passed], [201, true]);
  assert.equal((await release(reviewer, made.body.id, e.body.id)).status, 200);
  const second = await t.call(operator, 'POST', `${G}/agents/${made.body.agentId}/versions`, { spec: { ...SPEC, instructions: 'Read one case twice.' } });
  assert.deepEqual([second.status, second.body.version], [201, 2]); assert.deepEqual(await statuses(made.body.agentId), ['1 active', '2 candidate']);
  assert.equal((await release(reviewer, second.body.id, (await evaluate(operator, second.body.id)).body.id)).status, 200);
  assert.deepEqual(await statuses(made.body.agentId), ['2 active', '1 replaced']);
  const seen = (await list(reviewer)).items.find(a => a.name === 'triage-agent')!;
  assert.deepEqual([seen.owner, seen.versions[0]!.approver, seen.versions[0]!.evaluations[0]!.recordedBy, seen.versions[0]!.evaluationCount], ['Casey Lin', 'Jordan Blake', 'Casey Lin', 1]);
  assert.equal((await t.call(operator, 'POST', `${G}/agents/${made.body.agentId}/suspend`, { reason: 'Wrong answers' })).status, 200);
  assert.deepEqual(await statuses(made.body.agentId), ['2 suspended', '1 replaced']);
  await refused(await t.call(operator, 'POST', `${G}/agents/${made.body.agentId}/suspend`, { reason: 'Again' }), 409, 'not_active', 'agent.suspend');
  await refused(await release(reviewer, second.body.id, e.body.id), 409, 'not_a_candidate', 'agent.activate');
  assert.deepEqual((await t.owner.query("SELECT envelope->>'type' AS t FROM event WHERE envelope->'data'->>'agentId'=$1 ORDER BY seq", [made.body.agentId])).rows.map(r => r.t),
    ['agent.registered', 'agent.evaluated', 'agent.activated', 'agent.registered', 'agent.evaluated', 'agent.activated', 'agent.suspended']);
});

test('each role can do only what it may, and another organization sees nothing', async () => {
  const { agentId, id: version } = await activeAgent(), may: Record<string, string[]> = { register: ['sponsor', 'operator'], activate: ['reviewer'], approve_risk: ['reviewer'], suspend: ['admin', 'reviewer', 'operator'] };
  for (const role of ['admin', 'sponsor', 'reviewer', 'operator', 'auditor']) {
    const cookie = await t.as(role); assert.ok((await list(cookie)).items.length > 0, role);
    if (!may.register!.includes(role)) { await refused(await register(cookie), 403, 'role_not_permitted', 'agent.register'); await refused(await evaluate(cookie, version), 403, 'role_not_permitted', 'agent.register'); await refused(await t.call(cookie, 'POST', `${G}/agents/${agentId}/owner`), 403, 'role_not_permitted', 'agent.register'); }
    if (!may.activate!.includes(role)) { await refused(await release(cookie, version, null), 403, 'role_not_permitted', 'agent.activate'); await refused(await release(cookie, version, null, 'risk-approval'), 403, 'role_not_permitted', 'agent.approve_risk'); }
    if (!may.suspend!.includes(role)) await refused(await t.call(cookie, 'POST', `${G}/agents/${agentId}/suspend`, { reason: 'Not mine to do' }), 403, 'role_not_permitted', 'agent.suspend');
  }
  assert.equal((await list(await t.as('admin', HARBOR))).items.length, 0);
  await refused(await release(await t.as('reviewer', HARBOR), version, null), 404, 'not_found', 'agent.activate');
  await refused(await t.call(await t.as('operator', HARBOR), 'POST', `${G}/agents/${agentId}/versions`, { spec: SPEC }), 404, 'not_found', 'agent.register');
  assert.deepEqual(await statuses(agentId), ['1 active']);
});

test('prohibited, incomplete and duplicate registrations are refused and recorded', async () => {
  const operator = await t.as('operator');
  await refused(await register(operator, { riskTier: 'R4' }), 403, 'risk_tier_not_permitted', 'agent.register');
  await refused(await register(operator, { stopConditions: '  ' }), 403, 'registration_incomplete', 'agent.register');
  assert.equal((await register(operator, {}, 'only-once')).status, 201); await refused(await register(operator, {}, 'only-once'), 409, 'cannot_register', 'agent.register');
  assert.equal((await register(operator, { maxClassification: 'restricted' as 'internal' })).status, 422); assert.equal((await register(operator, { suite: { ...SPEC.suite, qualityNeeded: 32 } })).status, 422);
  const made = (await register(operator)).body; assert.equal((await evaluate(operator, made.id, { qualityPassed: 32 })).reason, 'invalid_counts');
  await refused(await t.call(await t.as('sponsor'), 'POST', `${G}/agents/${made.agentId}/versions`, { spec: SPEC }), 409, 'not_owner', 'agent.register');
  assert.equal(agentHash(SPEC), agentHash({ ...SPEC, tools: [...SPEC.tools].reverse() })); assert.notEqual(agentHash(SPEC), agentHash({ ...SPEC, budgetCents: 51 }));
});

test('only passing, current results with stated limits can be activated', async () => {
  const operator = await t.as('operator'), reviewer = await t.as('reviewer'), { id: v } = (await register(operator)).body;
  await refused(await release(reviewer, v, null), 403, 'evaluation_missing', 'agent.activate');
  for (const bad of [{ criticalPassed: 4 }, { qualityPassed: 27 }, { limitations: ' ' }]) await refused(await release(reviewer, v, (await evaluate(operator, v, bad)).body.id), 403, 'evaluation_missing', 'agent.activate');
  const first = (await evaluate(operator, v)).body.id, second = (await evaluate(operator, v, { qualityPassed: 31 })).body.id;
  await refused(await release(reviewer, v, first), 409, 'evaluation_changed', 'agent.activate');
  assert.equal((await release(reviewer, v, second)).status, 200);
  await refused(await evaluate(operator, v), 409, 'not_a_candidate', 'agent.register');
});

test('nobody activates what they wrote or tested, even after changing role', async () => {
  const sponsor = await t.as('sponsor'), wrote = (await register(sponsor)).body, tested = (await register(await t.as('operator'))).body;
  const a = (await evaluate(await t.as('operator'), wrote.id)).body.id, b = (await evaluate(sponsor, tested.id)).body.id;
  await asSecondReviewer(async cookie => {
    await refused(await release(cookie, wrote.id, a), 403, 'separation_of_duties', 'agent.activate');
    await refused(await release(cookie, tested.id, b), 409, 'separation_of_duties', 'agent.activate');
  });
  const again = await t.as('sponsor'), wroteR3 = (await register(again, { riskTier: 'R3' })).body, testedR3 = (await register(await t.as('operator'), { riskTier: 'R3' })).body;
  const c = (await evaluate(await t.as('operator'), wroteR3.id)).body.id, d = (await evaluate(again, testedR3.id)).body.id;
  await asSecondReviewer(async cookie => {
    await refused(await release(cookie, wroteR3.id, c, 'risk-approval'), 403, 'separation_of_duties', 'agent.approve_risk');
    await refused(await release(cookie, testedR3.id, d, 'risk-approval'), 409, 'separation_of_duties', 'agent.approve_risk');
  });
  await assert.rejects(t.owner.query("UPDATE agent_version SET approver_id = author_id, status='active' WHERE id=$1", [wrote.id]), /check constraint/, 'the database refuses too');
});

test('a sensitive agent needs two approvals from two people, both on the newest results', async () => {
  const operator = await t.as('operator'), reviewer = await t.as('reviewer'), { id: v } = (await register(operator, { riskTier: 'R3' })).body, e = (await evaluate(operator, v)).body.id;
  await refused(await release(reviewer, v, e), 409, 'risk_approval_required', 'agent.activate', 'review');
  assert.ok((await t.call(await t.as('auditor'), 'GET', '/decisions')).body.items.some((d: { outcome: string }) => d.outcome === 'review'));
  assert.equal((await release(reviewer, v, e, 'risk-approval')).status, 200);
  await refused(await release(reviewer, v, e), 403, 'separation_of_duties', 'agent.activate'); // Accepted, by this same person: nothing is waited for, somebody else is needed.
  await refused(await release(reviewer, v, e, 'risk-approval'), 409, 'risk_approval_not_needed', 'agent.approve_risk');
  const newer = (await evaluate(operator, v, { qualityPassed: 30 })).body.id;
  await refused(await release(reviewer, v, newer), 409, 'risk_approval_required', 'agent.activate', 'review'); // Newer results need their own approval, so now it does wait for one.
  await asSecondReviewer(async other => {
    await refused(await release(other, v, newer), 409, 'risk_approval_required', 'agent.activate', 'review');
    await refused(await release(reviewer, v, e, 'risk-approval'), 409, 'evaluation_changed', 'agent.approve_risk');
    assert.equal((await release(reviewer, v, newer, 'risk-approval')).status, 200);
    assert.equal((await release(other, v, newer)).status, 200);
  });
  const { id: ordinary } = (await register(operator)).body;
  await refused(await release(reviewer, ordinary, null, 'risk-approval'), 409, 'risk_approval_not_needed', 'agent.approve_risk');
});

test('an agent whose owner has left can be taken over, and nobody can take a colleague\'s', async () => {
  const { agentId } = await activeAgent(), sponsor = await t.as('sponsor'), operator = await t.as('operator'), waiting = (await t.call(operator, 'POST', `${G}/agents/${agentId}/versions`, { spec: SPEC })).body.id, e = (await evaluate(operator, waiting)).body.id;
  await refused(await t.call(sponsor, 'POST', `${G}/agents/${agentId}/owner`), 409, 'owner_active', 'agent.register');
  await t.owner.query("UPDATE membership SET status='suspended' WHERE user_id=$1", [id('operator')]);
  try {
    assert.equal((await list(sponsor)).items.find(a => a.id === agentId)!.ownerActive, false);
    await refused(await release(await t.as('reviewer'), waiting, e), 409, 'registration_incomplete', 'agent.activate');
    const both = await Promise.all([1, 2].map(() => t.call(sponsor, 'POST', `${G}/agents/${agentId}/owner`))); assert.deepEqual(both.map(r => r.status).sort(), [200, 409]);
    assert.deepEqual(((a) => [a.owner, a.ownerActive])((await list(sponsor)).items.find(a => a.id === agentId)!), ['Morgan Reyes', true]);
  } finally { await t.owner.query("UPDATE membership SET status='active' WHERE user_id=$1", [id('operator')]); }
});

test('suspending works while stopped and without a policy; activating does not', async () => {
  const { agentId } = await activeAgent(), other = await activeAgent(), admin = await t.as('admin'), reviewer = await t.as('reviewer');
  assert.equal((await t.call(admin, 'POST', `${G}/stop`, { reason: 'Agent trouble' })).status, 200);
  try { await refused(await release(reviewer, other.id, null), 403, 'platform_stopped', 'agent.activate'); assert.equal((await t.call(admin, 'POST', `${G}/agents/${agentId}/suspend`, { reason: 'Trouble' })).status, 200); }
  finally { await t.call(reviewer, 'POST', `${G}/resume`); }
  await t.owner.query('UPDATE policy_version SET active=false WHERE tenant_id=$1', [NORTHLINE.id]);
  try { assert.ok((await list(admin)).items.length); assert.equal((await t.call(admin, 'POST', `${G}/agents/${other.agentId}/suspend`, { reason: 'No policy' })).status, 200); }
  finally { await t.owner.query('UPDATE policy_version SET active=true WHERE tenant_id=$1 AND version=(SELECT max(version) FROM policy_version WHERE tenant_id=$1)', [NORTHLINE.id]); }
});

test('two activations at once leave one active version, and suspending waits for work being saved', async () => {
  const operator = await t.as('operator'), reviewer = await t.as('reviewer'), { agentId } = await activeAgent();
  const versions = []; for (let i = 0; i < 2; i++) { const v = (await t.call(operator, 'POST', `${G}/agents/${agentId}/versions`, { spec: SPEC })).body.id as string; versions.push([v, (await evaluate(operator, v)).body.id] as const); }
  const shown = await activeNow(versions[0]![0]), both = await Promise.all(versions.map(([v, e]) => release(reviewer, v, e, 'activate', shown)));
  assert.deepEqual(both.map(r => r.status).sort(), [200, 409]); await refused(both.find(r => r.status === 409)!, 409, 'version_changed', 'agent.activate');
  assert.equal((await statuses(agentId)).filter(s => s.endsWith('active')).length, 1);
  const work = await t.owner.connect(); let done = false;
  try {
    await work.query('BEGIN'); await work.query("SELECT set_config('app.tenant_id',$1,true)", [NORTHLINE.id]); await work.query('SELECT lock_organization(false)');
    const pending = t.call(reviewer, 'POST', `${G}/agents/${agentId}/suspend`, { reason: 'During work' }).then(r => { done = true; return r; });
    await new Promise(r => setTimeout(r, 400)); assert.equal(done, false); await work.query('COMMIT'); assert.equal((await pending).status, 200);
  } finally { await work.query('ROLLBACK').catch(() => {}); work.release(); }
});

test('nothing from before a suspension can bring the agent back', async () => {
  const operator = await t.as('operator'), reviewer = await t.as('reviewer'), { agentId } = await activeAgent(), next = () => t.call(operator, 'POST', `${G}/agents/${agentId}/versions`, { spec: SPEC });
  const waiting = (await next()).body.id, e = (await evaluate(operator, waiting)).body.id;
  assert.equal((await t.call(reviewer, 'POST', `${G}/agents/${agentId}/suspend`, { reason: 'Gave harmful answers' })).status, 200);
  assert.deepEqual(await statuses(agentId), ['2 withdrawn', '1 suspended']);
  await refused(await release(reviewer, waiting, e), 409, 'not_a_candidate', 'agent.activate'); await refused(await evaluate(operator, waiting), 409, 'not_a_candidate', 'agent.register');
  const fresh = (await next()).body.id; await refused(await release(reviewer, fresh, e), 403, 'evaluation_missing', 'agent.activate');
  assert.equal((await release(reviewer, fresh, (await evaluate(operator, fresh)).body.id)).status, 200);
});

test('whoever recorded any result cannot approve, and a suspended sensitive version is not "waiting"', async () => {
  const { id: v } = (await register(await t.as('operator'), { riskTier: 'R3' })).body; await evaluate(await t.as('sponsor'), v, { criticalPassed: 0 });
  const operator = await t.as('operator'), noLimits = (await evaluate(operator, v, { limitations: '' })).body.id;
  await refused(await release(await t.as('reviewer'), v, noLimits, 'risk-approval'), 409, 'evaluation_missing', 'agent.approve_risk');
  const e = (await evaluate(operator, v)).body.id; assert.equal((await release(await t.as('reviewer'), v, e, 'risk-approval')).status, 200);
  await asSecondReviewer(async cookie => refused(await release(cookie, v, e), 409, 'separation_of_duties', 'agent.activate'));
  await t.owner.query("UPDATE agent_version SET status='withdrawn', risk_approver_id=null WHERE id=$1", [v]);
  await refused(await release(await t.as('reviewer'), v, e), 409, 'not_a_candidate', 'agent.activate');
});

test('an owner whose role can no longer register agents can be replaced', async () => {
  const { agentId } = await activeAgent();
  await t.owner.query("UPDATE membership SET role='auditor' WHERE user_id=$1", [id('operator')]);
  try {
    const sponsor = await t.as('sponsor'); assert.equal((await list(sponsor)).items.find(a => a.id === agentId)!.ownerActive, false);
    assert.equal((await t.call(sponsor, 'POST', `${G}/agents/${agentId}/owner`)).status, 200); assert.equal((await t.call(sponsor, 'POST', `${G}/agents/${agentId}/versions`, { spec: SPEC })).status, 201);
  } finally { await t.owner.query("UPDATE membership SET role='operator' WHERE user_id=$1", [id('operator')]); }
});

test('a stop is not held up by a queue of suspensions, and odd characters are refused', async () => {
  const operator = await t.as('operator'), admin = await t.as('admin'), { agentId } = await activeAgent();
  const queue = Array.from({ length: 300 }, () => t.call(operator, 'POST', `${G}/agents/${agentId}/suspend`, { reason: 'Again and again' }).catch(() => null));
  await new Promise(r => setTimeout(r, 300)); let waiting = true; const all = Promise.all(queue).then(() => { waiting = false; });
  assert.equal((await t.call(admin, 'POST', `${G}/stop`, { reason: 'Right now' })).status, 200); const early = waiting;
  await all; await t.call(await t.as('reviewer'), 'POST', `${G}/resume`); assert.ok(early, 'the stop went ahead of the queue');
  assert.equal((await register(operator, { instructions: 'half \ud800' })).status, 422); assert.equal((await register(operator, { instructions: 'whole \ud83d\ude00' })).status, 201);
});

test('an organization can have 100 agents', async () => {
  const have = (await list(await t.as('admin'))).items.length;
  await t.owner.query("INSERT INTO agent (id, tenant_id, name, owner_id) SELECT gen_random_uuid(), $1, 'filler-' || n, $2 FROM generate_series(1, $3::int) n", [NORTHLINE.id, id('operator'), 99 - have]);
  try { const operator = await t.as('operator'); assert.equal((await register(operator)).status, 201); await refused(await register(operator), 409, 'cannot_register', 'agent.register'); }
  finally { await t.owner.query("DELETE FROM agent WHERE name LIKE 'filler-%'"); }
});
