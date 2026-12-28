// Register, evaluate, activate and suspend agents (docs/adr/0006-agent-register.md). Nothing here runs an agent.
import { randomUUID } from 'node:crypto';
import { ApiError, judge, notFound, ok, type Ctx, type ModuleRoute, type Result } from '../../packages/module-kit/index.ts';
import { sha256 } from '../../packages/security/credentials.ts';
import { body, settle, tell } from './common.ts';
import { SPECS, type ActivateAgentBody, type AgentBody, type AgentSpecT, type EvaluationBody, type ReleaseBody, type StopBody, type VersionBody } from './contract.ts';

const LIST = `SELECT a.id, a.name, a.owner_id AS "ownerId", o.name AS owner, can_own_agents(a.owner_id) AS "ownerActive",
  (SELECT coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'version', v.version, 'status', v.status, 'spec', v.spec, 'hash', v.hash, 'authorId', v.author_id, 'author', w.name, 'riskApproverId', v.risk_approver_id, 'riskApprover', r.name, 'riskEvaluationId', v.risk_evaluation_id,
      'approver', p.name, 'createdAt', v.created_at, 'activatedAt', v.activated_at, 'suspendedReason', v.suspended_reason, 'evaluationCount', (SELECT count(*) FROM agent_evaluation e WHERE e.version_id = v.id),
      'evaluations', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'criticalPassed', e.critical_passed, 'qualityPassed', e.quality_passed, 'passed', e.passed, 'limitations', e.limitations, 'evidence', e.evidence, 'recordedBy', b.name, 'recordedAt', e.recorded_at) ORDER BY e.seq DESC), '[]')
        FROM (SELECT * FROM agent_evaluation x WHERE x.version_id = v.id ORDER BY x.seq DESC LIMIT 10) e JOIN app_user b ON b.id = e.recorded_by)) ORDER BY v.status = 'active' DESC, v.version DESC), '[]')
    FROM (SELECT *, row_number() OVER (ORDER BY status = 'active' DESC, version DESC) AS n FROM agent_version WHERE agent_id = a.id) v
    JOIN app_user w ON w.id = v.author_id LEFT JOIN app_user r ON r.id = v.risk_approver_id LEFT JOIN app_user p ON p.id = v.approver_id WHERE v.n <= 11) AS versions
  FROM agent a JOIN app_user o ON o.id = a.owner_id ORDER BY a.name`;
type Agent = { id: string; owner: string; ownerActive: boolean };
type Version = { id: string; agentId: string; version: number; status: string; author: string; riskApprover: string | null; riskEvaluation: string | null; spec: AgentSpecT; evaluation: string | null; passed: boolean | null; limitations: string | null; /** Whether the caller recorded any of its test results. */ tested: boolean; /** The version this agent runs now. */ activeId: string | null };
const agentOf = async (c: Ctx, id: string) => (await c.tx.query(`SELECT a.id, a.owner_id AS owner, can_own_agents(a.owner_id) AS "ownerActive" FROM agent a WHERE a.id = $1`, [id])).rows[0] as Agent | undefined;
/** The version with its newest test results. */
const versionOf = async (c: Ctx) => (await c.tx.query(`SELECT v.id, v.agent_id AS "agentId", v.version, v.status, v.author_id AS author, v.risk_approver_id AS "riskApprover", v.risk_evaluation_id AS "riskEvaluation", v.spec, e.id AS evaluation, e.passed, e.limitations,
  EXISTS (SELECT 1 FROM agent_evaluation y WHERE y.version_id = v.id AND y.recorded_by = $2) AS tested, (SELECT a.id FROM agent_version a WHERE a.agent_id = v.agent_id AND a.status = 'active') AS "activeId"
  FROM agent_version v LEFT JOIN LATERAL (SELECT * FROM agent_evaluation x WHERE x.version_id = v.id ORDER BY x.seq DESC LIMIT 1) e ON true WHERE v.id = $1`, [c.id, c.who.userId])).rows[0] as Version | undefined;
/** The same content always gives the same hash, whatever order the caller sent it in. */
export const agentHash = (spec: AgentSpecT) => sha256(JSON.stringify({ ...spec, models: [...spec.models].sort(), tools: [...spec.tools].sort() }, (_k, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1)) : v));

/** A new agent, or a new version of one the caller owns. The caller is always the author and owner. */
async function register(c: Ctx, agent: Agent | null, name: string | null, spec: AgentSpecT): Promise<Result> {
  const id = randomUUID(), hash = agentHash(spec);
  const verdict = await judge(c, 'agent.register', { id, owner: c.who.userId, ownerInOrganization: c.access.role !== null, riskTier: spec.riskTier, stopConditions: !!spec.stopConditions });
  const early = agent && agent.owner !== c.who.userId && 'not_owner';
  const made = verdict.allow && !early ? (await c.tx.query('SELECT * FROM register_agent_version($1,$2,$3,$4,$5,$6)', [agent?.id ?? null, name, id, spec, hash, c.who.userId])).rows[0] as { agent_id: string; version: number } | undefined : undefined;
  const refused = await settle(c, 'agent.register', id, verdict, early || (!made && 'cannot_register'));
  if (refused) return refused;
  await tell(c, 'agent.registered', { agentId: made!.agent_id, versionId: id, version: made!.version, hash, riskTier: spec.riskTier, policyVersion: verdict.policyVersion });
  return ok({ agentId: made!.agent_id, id, version: made!.version }, 201);
}

export const agentRoutes: ModuleRoute[] = [
  { spec: SPECS.agents, action: 'agent.read', handler: async c => {
    const { rows } = await c.tx.query(LIST);
    // Times inside the grouped rows arrive as text in the database's own format.
    for (const a of rows) for (const v of a.versions) { v.createdAt = new Date(v.createdAt).toISOString(); v.activatedAt &&= new Date(v.activatedAt).toISOString(); for (const e of v.evaluations) e.recordedAt = new Date(e.recordedAt).toISOString(); }
    return ok({ items: rows });
  } },
  { spec: SPECS.registerAgent, action: 'agent.register', handler: async c => { const { name, spec } = body<typeof AgentBody>(c); return register(c, null, name, spec); } },
  { spec: SPECS.agentVersion, action: 'agent.register', handler: async c => { const agent = await agentOf(c, c.id); return agent ? register(c, agent, null, body<typeof VersionBody>(c).spec) : notFound(c, 'agent.register', c.id); } },
  { spec: SPECS.takeAgent, action: 'agent.register', handler: async c => {
    const agent = await agentOf(c, c.id);
    if (!agent) return notFound(c, 'agent.register', c.id);
    const { rows: [latest] } = await c.tx.query('SELECT spec FROM agent_version WHERE agent_id = $1 ORDER BY version DESC LIMIT 1', [c.id]);
    const verdict = await judge(c, 'agent.register', { id: c.id, owner: c.who.userId, ownerInOrganization: c.access.role !== null, riskTier: latest.spec.riskTier, stopConditions: !!latest.spec.stopConditions });
    const taken = verdict.allow && !agent.ownerActive && (await c.tx.query('SELECT take_agent($1,$2) AS done', [c.id, c.who.userId])).rows[0].done;
    const refused = await settle(c, 'agent.register', c.id, verdict, !taken && 'owner_active');
    if (refused) return refused;
    await tell(c, 'agent.owner_changed', { agentId: c.id, from: agent.owner, to: c.who.userId, policyVersion: verdict.policyVersion });
    return ok({ done: true });
  } },
  { spec: SPECS.suspendAgent, action: 'agent.suspend', handler: async c => {
    if (!await agentOf(c, c.id)) return notFound(c, 'agent.suspend', c.id);
    const { reason } = body<typeof StopBody>(c), verdict = await judge(c, 'agent.suspend', { id: c.id });
    const done = verdict.allow && (await c.tx.query('SELECT suspend_agent($1,$2) AS done', [c.id, reason])).rows[0].done;
    const refused = await settle(c, 'agent.suspend', c.id, verdict, !done && 'not_active');
    if (refused) return refused;
    await tell(c, 'agent.suspended', { agentId: c.id, reason, policyVersion: verdict.policyVersion });
    return ok({ done: true });
  } },
  { spec: SPECS.evaluate, action: 'agent.register', handler: async c => {
    const v = await versionOf(c), { criticalPassed, qualityPassed, limitations, evidence } = body<typeof EvaluationBody>(c);
    if (!v) return notFound(c, 'agent.register', c.id);
    const { suite, riskTier, stopConditions } = v.spec, id = randomUUID();
    if (criticalPassed > suite.criticalCases || qualityPassed > suite.qualityCases) throw new ApiError(422, 'invalid', 'invalid_counts', `More passes than cases: this version has ${suite.criticalCases} critical and ${suite.qualityCases} quality cases.`);
    const verdict = await judge(c, 'agent.register', { id: c.id, owner: c.who.userId, ownerInOrganization: c.access.role !== null, riskTier, stopConditions: !!stopConditions });
    const refused = await settle(c, 'agent.register', c.id, verdict, v.status !== 'candidate' && 'not_a_candidate');
    if (refused) return refused;
    const passed = criticalPassed === suite.criticalCases && qualityPassed >= suite.qualityNeeded;
    await c.tx.query('INSERT INTO agent_evaluation (id,tenant_id,version_id,recorded_by,critical_passed,quality_passed,passed,limitations,evidence) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [id, c.who.tenantId, c.id, c.who.userId, criticalPassed, qualityPassed, passed, limitations, evidence]);
    await tell(c, 'agent.evaluated', { agentId: v.agentId, versionId: c.id, evaluationId: id, criticalPassed, qualityPassed, passed, policyVersion: verdict.policyVersion });
    return ok({ id, passed }, 201);
  } },
  { spec: SPECS.approveRisk, action: 'agent.approve_risk', handler: async c => {
    // Taken before reading, so two approvals at once cannot both see it waiting.
    await c.tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 7405))', [c.id]);
    const v = await versionOf(c);
    if (!v) return notFound(c, 'agent.approve_risk', c.id);
    const verdict = await judge(c, 'agent.approve_risk', { id: c.id, author: v.author });
    const refused = await settle(c, 'agent.approve_risk', c.id, verdict, v.status !== 'candidate' ? 'not_a_candidate' : v.spec.riskTier !== 'R3' || (v.riskApprover && v.riskEvaluation === v.evaluation) ? 'risk_approval_not_needed'
      : body<typeof ReleaseBody>(c).evaluationId !== v.evaluation ? 'evaluation_changed' : !v.passed || !v.limitations ? 'evaluation_missing' : v.tested && 'separation_of_duties');
    if (refused) return refused;
    await c.tx.query('SELECT approve_agent_risk($1,$2,$3)', [c.id, v.evaluation, c.who.userId]);
    await tell(c, 'agent.risk_approved', { agentId: v.agentId, versionId: c.id, evaluationId: v.evaluation, policyVersion: verdict.policyVersion });
    return ok({ done: true });
  } },
  { spec: SPECS.activateAgent, action: 'agent.activate', handler: async c => {
    const v = await versionOf(c);
    if (!v) return notFound(c, 'agent.activate', c.id);
    const agent = (await agentOf(c, v.agentId))!;
    const { evaluationId, replaces } = body<typeof ActivateAgentBody>(c);
    const answer = await judge(c, 'agent.activate', { id: c.id, author: v.author, riskTier: v.spec.riskTier, evalPassed: v.passed, limitationsStated: !!v.limitations, evalForVersion: v.evaluation && v.id,
      // Only a candidate can be waiting for a risk approval.
      independentRiskApproval: v.status !== 'candidate' || !!v.riskApprover && v.riskApprover !== c.who.userId && v.riskEvaluation === v.evaluation });
    // The risk is accepted, by this same person. So nothing is waited for: it needs somebody else.
    const own = answer.reasonCode === 'risk_approval_required' && v.riskApprover === c.who.userId && v.riskEvaluation === v.evaluation;
    const verdict = own ? { ...answer, review: false, reasonCode: 'separation_of_duties' } : answer;
    const refused = await settle(c, 'agent.activate', c.id, verdict, v.status !== 'candidate' ? 'not_a_candidate' : evaluationId !== v.evaluation ? 'evaluation_changed' : replaces !== v.activeId ? 'version_changed'
      : v.tested ? 'separation_of_duties' : !agent.ownerActive && 'registration_incomplete');
    if (refused) return refused;
    await c.tx.query('SELECT activate_agent($1,$2)', [c.id, c.who.userId]);
    await tell(c, 'agent.activated', { agentId: v.agentId, versionId: c.id, version: v.version, evaluationId: v.evaluation, policyVersion: verdict.policyVersion });
    return ok({ done: true });
  } },
];
