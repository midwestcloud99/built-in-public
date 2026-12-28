// Runs the governance decision cases against the real decide() for every action it knows.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { POLICY } from '../../fixtures/seed.ts';
import { ACTIONS, type Action } from '../../packages/contracts/index.ts';
import { approvalProblem, decide, type Caller, type ChangeFacts, type PolicyResult } from '../../packages/security/policy.ts';

type Case = { id: string; base: string; label: string; change: Record<string, unknown>; expect: { outcome: string; reason: string } };
const { bases, cases } = JSON.parse(readFileSync(new URL('../../docs/governance/fixtures/decision-cases.json', import.meta.url), 'utf8')) as { bases: Record<string, { request: any }>; cases: Case[] };
const planned = new Set(Object.values(bases).map(b => b.request.action));
function request(c: Case) {
  const q = structuredClone(bases[c.base]!.request);
  for (const [path, value] of Object.entries(c.change)) { const keys = path.split('.'), last = keys.pop()!, target = keys.reduce((o, k) => o[k], q); if (value === '<absent>') delete target[last]; else target[last] = value; }
  return q;
}
/** Settled before decide(): the session lookup, the organization limit in the database, the active-policy query and the database clock. Covered by the API tests. */
const earlier = (c: Case, q: any) => ['not_authenticated', 'not_found'].includes(c.expect.reason) || q.actor?.type !== 'user' || q.environment?.now == null || (q.policy && (q.policy.status !== 'active' || q.policy.version == null))
  // The audit log is a list, so there is no single record ID to be missing.
  || (q.action === 'decision.read' && !q.resource.id);

test('the real policy code gives the expected answer for every case it can be asked', () => {
  let ran = 0; const wrong: string[] = [];
  for (const c of cases) {
    const q = request(c);
    // Actions that are not built yet are skipped. An action nobody planned is asked, and must be refused.
    if (planned.has(q.action) && !ACTIONS.includes(q.action) || earlier(c, q)) continue;
    const who: Caller = { actorId: q.actor.id, role: q.actor.role, stopped: q.environment.killSwitch };
    const policy = q.policy && { version: q.policy.version, rules: q.policy.readable ? POLICY : 'unreadable' };
    const got = (decide as (...a: unknown[]) => PolicyResult)(policy, who, q.action as Action, { ...q.resource, proposerId: q.resource.proposer, ownerInOrganization: q.resource.ownerTenant === q.actor.tenant, authors: [], now: q.environment.now, membership: q.actor.membership });
    ran++;
    if ((got.allow ? 'allow' : got.review ? 'review' : 'deny') !== c.expect.outcome || got.reasonCode !== c.expect.reason) wrong.push(`${c.id} ${c.base}: ${c.label}: expected ${c.expect.reason}, got ${got.reasonCode}`);
  }
  assert.deepEqual(wrong, []);
  assert.equal(ran, 565);
});

/** Settled by the checks on the agent, the person it acts for and the classification, before a change is proposed. See the last test here and modules/agents. */
const byAgents = ['not_authenticated', 'not_found', 'policy_unavailable', 'policy_invalid', 'role_not_permitted', 'platform_stopped', 'agent_mismatch', 'agent_version_not_active', 'risk_tier_not_permitted', 'delegator_not_permitted', 'delegation_revoked', 'classification_unknown', 'classification_exceeds_grant', 'tool_not_granted'];
test('the real approval code gives the expected answer for every recorded change it can be asked about', () => {
  let ran = 0; const wrong: string[] = [];
  for (const c of cases.filter(c => c.base === 'record-change' && !byAgents.includes(c.expect.reason))) {
    const q = request(c), a = q.approval, g = q.agent;
    if (q.environment?.now == null || !g || !q.delegator) continue; // Read from the database clock, the agent register and the run.
    const facts = { tenant: q.actor.tenant, action: q.action, change: 'record', source: null, recordId: q.resource.id, revision: q.resource.revision, payloadHash: q.payloadHash, requestedBy: q.delegator.id, agentVersion: g.version, agentReady: g.status === 'active' && g.ownerActive === true && g.evalPassed === true, authors: [q.actor.id],
      policyVersion: q.policy.version, receiptExists: q.receiptExists, cancelled: q.cancelled, now: q.environment.now, approval: a && { ...a, change: 'record', source: null, recordId: a.resourceId, revision: a.resourceRevision } } as ChangeFacts;
    const got = approvalProblem({ version: q.policy.version, rules: POLICY }, facts) ?? 'permitted';
    ran++; if (got !== c.expect.reason) wrong.push(`${c.id}: ${c.label}: expected ${c.expect.reason}, got ${got}`);
  }
  assert.deepEqual(wrong, []);
  assert.equal(ran, 96);
});

/** The rest is settled by the run (who it is for), the register (only one version is active), the gateway (approval, place, budget) or the task's code, which gives a tool its arguments and never sends anything elsewhere. */
const bySteps = ['permitted', 'policy_unavailable', 'platform_stopped', 'agent_not_active', 'risk_tier_not_permitted', 'classification_unknown', 'classification_exceeds_grant', 'model_not_granted', 'tool_not_granted'];
test('the real policy code gives the expected answer for every step of an agent it can be asked about', () => {
  let ran = 0; const wrong: string[] = [];
  for (const c of cases.filter(c => ['call-model', 'call-tool'].includes(c.base) && bySteps.includes(c.expect.reason))) {
    const q = request(c), g = q.agent;
    // The caller here is the person. Whether the tests passed is decided when a version is activated, and only an activated one is active.
    const who: Caller = { actorId: q.delegator.id, role: q.delegator.role, stopped: q.environment.killSwitch }, facts = { id: q.resource.id, status: g.evalPassed ? g.status : 'candidate', ownerActive: g.ownerActive, riskTier: g.riskTier, maxClassification: g.maxClassification, classification: q.resource.classification };
    const got = (decide as (...a: unknown[]) => PolicyResult)(q.policy && { version: q.policy.version, rules: POLICY }, who, q.action as Action, { ...facts, ...(q.action === 'model.call' ? { model: q.model.id, granted: g.models ?? [] } : { tool: q.tool.id, granted: g.tools ?? [], proposes: false }) });
    ran++; if (got.reasonCode !== c.expect.reason) wrong.push(`${c.id}: ${c.label}: expected ${c.expect.reason}, got ${got.reasonCode}`);
  }
  assert.deepEqual(wrong, []);
  assert.equal(ran, 82);
});
