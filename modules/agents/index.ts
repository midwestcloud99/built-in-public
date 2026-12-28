// Agents: triage of service cases, by an agent or by the keyword rules (triage.ts), one question answered from the knowledge library (answer.ts),
// a recommendation on one pair of party rows (match.ts) and the weekly brief for the sponsor (brief.ts).
import type { z } from 'zod';
import type { Action, PageQuery } from '../../packages/contracts/index.ts';
import { notFound, ok, type Ctx, type ModuleRoute, type OutsideCall, type PlatformModule } from '../../packages/module-kit/index.ts';
import { activePolicy } from '../../packages/persistence/index.ts';
import { permits } from '../../packages/security/policy.ts';
import { modelCalls } from '../ai-infrastructure/gateway.ts';
import { callsOf, missingModels, missingModelsOf } from '../ai-infrastructure/usage.ts';
import { readCase, readCases } from '../data/cases.ts';
import { readablePassages, type Reader } from '../knowledge/read.ts';
import { answer } from './answer.ts';
import { ANSWER_TASK, BRIEF, BRIEF_TASK, MATCH, MATCH_TASK, TASKS, TOOLS } from './answers.ts';
import { brief, BRIEF_READS } from './brief.ts';
import { SPECS, type AnswerRunT, type BriefT, type MatchAdviceT, type SaidT, type TriageRunT } from './contract.ts';
import { evaluation } from './evaluated.ts';
import { match } from './match.ts';
import { budgetMicros } from './runner.ts';
import { triage } from './triage.ts';
import { routes as scheduleRoutes, tick } from './schedule.ts';

const PAGE = 25, CASES = 100, NAMES = Object.values(TASKS);
/** From the run itself, so one that was stopped before it read anything is listed too. */
const ROWS = `SELECT r.id, r.task, r.input->>'caseId' AS "caseId", s.reference, s.classification = 'internal' AS readable, CASE WHEN v.id IS NOT NULL THEN json_build_object('name', a.name, 'version', v.version) END AS agent,
    r.status, r.reason_code AS "reasonCode", u.name AS "startedBy", r.created_at AS "createdAt", t.outcome, t.queue, t.question, t.reason, t.rules, r.correlation_id AS "correlationId", v.id AS "versionId", v.spec
  FROM run r JOIN app_user u ON u.id = r.created_by LEFT JOIN triage_run t ON t.run_id = r.id LEFT JOIN service_case s ON s.id = (r.input->>'caseId')::uuid
  LEFT JOIN agent_version v ON v.id = (r.input->>'agentVersionId')::uuid LEFT JOIN agent a ON a.id = v.agent_id`;
const may = async (c: Ctx, actions: readonly Action[]) => { const policy = await activePolicy(c.tx); return actions.every(action => permits(policy, { role: c.access.role, stopped: false, action }).allow); };
const seesCases = (c: Ctx) => may(c, ['data.read']);
/** Passages are quoted to the person who asks, so they are read as that person. */
const quoteReader = (c: Ctx): Reader => ({ tx: c.tx, tenantId: c.who.tenantId, personId: c.who.userId, correlationId: c.correlationId, use: 'quote' });
/** A question and the deciding word can repeat the case, so they are shown only while its text may be. */
function view(r: any, sees: boolean): TriageRunT {
  const open = sees && r.readable === true, said = (x: any): SaidT => ({ outcome: x.outcome, queue: x.queue ?? null, question: open ? x.question ?? null : null, reason: x.reason ?? null, hidden: !open && !!(x.question ?? x.matched) });
  return { id: r.id, method: r.task === TASKS.agent ? 'agent' : 'rules', caseId: r.caseId, reference: r.reference, agent: r.agent, status: r.status, reasonCode: r.reasonCode, startedBy: r.startedBy, createdAt: r.createdAt.toISOString(),
    answer: r.outcome ? said(r) : null, rules: r.rules ? { ...said(r.rules), matched: open ? r.rules.matched : null } : null };
}

/** Active versions whose owner can look after them, read once. The answer gives those whose grants cover `has` and not `lacks`. */
async function choicesOf(c: Ctx) {
  const { rows } = await c.tx.query("SELECT v.id, a.name, v.version, v.spec FROM agent_version v JOIN agent a ON a.id = v.agent_id WHERE v.status = 'active' AND can_own_agents(a.owner_id) ORDER BY a.name");
  const missing = await missingModelsOf(c.tx, rows.map(v => ({ id: v.id, models: v.spec.models })));
  return (has: string, lacks: string | null) => rows.filter(v => v.spec.tools.includes(has) && !(lacks && v.spec.tools.includes(lacks)))
    .map(v => ({ versionId: v.id, name: v.name, version: v.version, riskTier: v.spec.riskTier, models: v.spec.models, missingModels: missing.get(v.id)!, budgetMicros: budgetMicros(v.spec) }));
}
const WHO = `CASE WHEN v.id IS NOT NULL THEN json_build_object('name', a.name, 'version', v.version) END AS agent, v.id AS "agentVersionId", r.status, r.reason_code AS "reasonCode", u.name AS "startedBy", r.created_at AS "createdAt"`;
const BY = `JOIN app_user u ON u.id = r.created_by LEFT JOIN agent_version v ON v.id = (r.input->>'agentVersionId')::uuid LEFT JOIN agent a ON a.id = v.agent_id`;
/** From the run itself, so one that was stopped before it had a result is listed too. Until there is a result, the question is the one the run was started with. */
const ANSWERS = `SELECT r.id, COALESCE(t.question, r.input->>'question') AS question, t.outcome, t.reason, t.answer, COALESCE(t.passage_ids, '{}') AS "passageIds", ${WHO}
  FROM run r LEFT JOIN answer_run t ON t.run_id = r.id ${BY} WHERE r.task = $1 ORDER BY r.created_at DESC, r.id DESC LIMIT ${PAGE}`;
/** From the run itself, so one that was stopped before it had a result is listed too. `readable`: neither row and neither record of the pair is restricted now. */
const ADVICE = `SELECT r.id, (r.input->>'matchId')::uuid AS "matchId", t.recommendation, t.reason, t.evidence, t.explanation, ${WHO},
    COALESCE((SELECT l.classification = 'internal' AND x.classification = 'internal' AND NOT EXISTS (SELECT 1 FROM party_gold g WHERE g.id IN (l.gold_id, x.gold_id) AND g.classification <> 'internal')
      FROM party_match m JOIN party_silver l ON l.id = m.left_silver JOIN party_silver x ON x.id = m.right_silver WHERE m.id = (r.input->>'matchId')::uuid), false) AS readable
  FROM run r LEFT JOIN match_recommendation t ON t.run_id = r.id ${BY} WHERE r.task = $1 ORDER BY r.created_at DESC, r.id DESC LIMIT 200`;
const BRIEFS = `SELECT r.id, f.figures, t.summary, t.reason, ${WHO} FROM run r LEFT JOIN brief_figures f ON f.run_id = r.id LEFT JOIN brief_run t ON t.run_id = r.id ${BY} WHERE r.task = $1`;
/** The figures count what other modules hold, so they are shown to someone who may read all of it. */
const briefView = ({ figures, summary, ...r }: any, sees: boolean): BriefT => ({ ...r, createdAt: r.createdAt.toISOString(), figures: sees ? figures : null, summary: sees ? summary : null, hidden: !sees && !!figures });

const routes: ModuleRoute[] = [
  { spec: SPECS.runs, action: 'run.read', handler: async c => {
    const { before } = c.req.query as z.infer<typeof PageQuery>, sees = await seesCases(c);
    const { rows } = await c.tx.query(`${ROWS} WHERE r.task = ANY($1) AND ($2::uuid IS NULL OR (r.created_at, r.id) < (SELECT created_at, id FROM run WHERE id = $2)) ORDER BY r.created_at DESC, r.id DESC LIMIT ${PAGE + 1}`, [NAMES, before ?? null]);
    return ok({ items: rows.slice(0, PAGE).map(r => view(r, sees)), nextCursor: rows.length > PAGE ? rows[PAGE - 1].id : null });
  } },
  { spec: SPECS.run, action: 'run.read', handler: async c => {
    const { rows: [r] } = await c.tx.query(`${ROWS} WHERE r.task = ANY($1) AND r.id = $2`, [NAMES, c.id]);
    if (!r) return notFound(c, 'run.read', c.id);
    const sees = await seesCases(c), found = await readCase(c.tx, r.caseId);
    const { rows: shown } = await c.tx.query('SELECT position, passage_id AS id, cited FROM triage_passage WHERE run_id = $1 ORDER BY position', [c.id]);
    const open = shown.length ? await readablePassages(quoteReader(c), shown.map(s => s.id)) : [];
    const { rows: tools } = await c.tx.query('SELECT tool, used_at AS "usedAt" FROM triage_step WHERE run_id = $1 AND tool = ANY($2) ORDER BY array_position($2, tool)', [c.id, Object.values(TOOLS)]);
    const { rows: [approval] } = await c.tx.query(`SELECT p.id, CASE WHEN p.status IN ('waiting','approved') AND p.expires_at <= clock_timestamp() THEN 'expired' ELSE p.status END AS status, p.payload->>'queue' AS queue, p.requested_at AS "requestedAt", p.expires_at AS "expiresAt", u.name AS approver, p.decided_at AS "decidedAt", p.void_reason AS "voidReason"
      FROM approval p LEFT JOIN app_user u ON u.id = p.approver_id WHERE p.run_id = $1`, [c.id]);
    const { rows: [receipt] } = await c.tx.query(`SELECT id, kind, result->>'queue' AS queue, committed_at AS "createdAt" FROM effect_receipt WHERE run_id = $1`, [c.id]);
    const { rows: refusals } = await c.tx.query(`SELECT action, reason_code AS "reasonCode", decided_at AS "decidedAt" FROM policy_decision WHERE correlation_id = $1 AND outcome = 'deny' AND action IN ('run.start','case.triage','case.record_queue','tool.call','model.call','data.read') ORDER BY decided_at, id`, [r.correlationId]);
    return ok({ ...view(r, sees), case: found && { classification: found.classification, text: sees ? found.summary : null, queue: found.queue }, tools,
      procedures: open.map(p => { const at = shown.find(s => s.id === p.id)!; return { id: p.id, number: at.position, code: p.code, title: p.title, version: p.version, passage: p.number, text: p.text, cited: at.cited }; }), withheld: shown.length - open.length,
      calls: (await callsOf(c.tx, [c.id])).map(({ runId: _, ...call }) => call), missingModels: r.spec ? await missingModels(c.tx, r.spec.models, r.versionId) : [], budgetMicros: r.spec ? budgetMicros(r.spec) : null, approval: approval ?? null, receipt: receipt ?? null, refusals });
  } },
  // Only someone who may start a run needs these.
  { spec: SPECS.choices, action: 'case.triage', handler: async c => {
    const { before } = c.req.query as z.infer<typeof PageQuery>, cases = await seesCases(c) ? await readCases(c.tx, { before: before ?? null, limit: CASES + 1, unsorted: true }) : [], choices = await choicesOf(c);
    return ok({ cases: cases.slice(0, CASES).map(s => ({ id: s.id, reference: s.reference, classification: s.classification, text: s.summary })), nextCursor: cases.length > CASES ? cases[CASES - 1]!.id : null,
      agents: choices(TOOLS.read, null), answerers: choices(TOOLS.search, TOOLS.read), matchers: choices(MATCH.tool, TOOLS.read), briefers: choices(BRIEF.tool, TOOLS.read) });
  } },
  // A question and its answer can repeat a document. They are shown to someone who may read documents and, now, every passage the answer rests on.
  { spec: SPECS.answers, action: 'run.read', handler: async c => {
    const reads = await may(c, ['document.read']), { rows } = await c.tx.query(ANSWERS, [ANSWER_TASK]), asked = [...new Set(rows.flatMap(r => r.passageIds as string[]))];
    // Every passage any of these answers rests on is asked about once, and each answer is shown by what came back.
    const readable = new Map((asked.length ? await readablePassages(quoteReader(c), asked) : []).map(s => [s.id, s]));
    return ok({ items: rows.map(({ passageIds, ...r }): AnswerRunT => {
      const sources = [...new Set(passageIds as string[])].flatMap(id => readable.get(id) ?? []), open = reads && sources.length === passageIds.length;
      return { ...r, createdAt: r.createdAt.toISOString(), question: open ? r.question : null, answer: open ? r.answer : null, hidden: !open, sources: sources.map(s => ({ code: s.code, title: s.title, number: s.number })), withheld: passageIds.length - sources.length };
    }) });
  } },
  // The evidence says nothing a row holds, but it is about party records, so it is for someone who may read them. The model's reply can repeat the rows: it is hidden as soon as either record is restricted.
  { spec: SPECS.recommendations, action: 'run.read', handler: async c => {
    const sees = await may(c, ['data.read']);
    return ok({ items: (await c.tx.query(ADVICE, [MATCH_TASK])).rows.map(({ readable, evidence, explanation, ...r }): MatchAdviceT => ({ ...r, createdAt: r.createdAt.toISOString(), evidence: sees ? evidence : null, explanation: sees && readable ? explanation : null, hidden: !!explanation && !(sees && readable) })) });
  } },
  { spec: SPECS.briefs, action: 'run.read', handler: async c => {
    const sees = await may(c, BRIEF_READS);
    // Runs that were stopped cannot push the last brief off the list: each kind has its own ten.
    const newest = (kind: string) => `(${BRIEFS} AND t.run_id IS ${kind} ORDER BY r.created_at DESC, r.id DESC LIMIT 10)`;
    return ok({ items: (await c.tx.query(`SELECT * FROM (${newest('NOT NULL')} UNION ALL ${newest('NULL')}) x ORDER BY x."createdAt" DESC, x.id DESC`, [BRIEF_TASK])).rows.map(r => briefView(r, sees)) });
  } },
  { spec: SPECS.brief, action: 'run.read', handler: async c => {
    const { rows: [r] } = await c.tx.query(`${BRIEFS} AND r.id = $2`, [BRIEF_TASK, c.id]);
    return r ? ok(briefView(r, await may(c, BRIEF_READS))) : notFound(c, 'run.read', c.id);
  } },
  { spec: SPECS.evaluation, action: 'run.read', handler: async () => ok({ evaluation }) },
];
/** The worker gives the address of the model provider. Without one, an agent's request is not made and the case goes to a person. */
export const createModule = (origin?: string): PlatformModule => {
  const calls: Record<string, OutsideCall> = modelCalls(origin);
  return { name: 'agents', routes: [...routes, ...scheduleRoutes], tick, tasks: { [TASKS.agent]: triage(calls, 'agent'), [TASKS.rules]: triage({}, 'rules'), [ANSWER_TASK]: answer(calls), [MATCH_TASK]: match(calls), [BRIEF_TASK]: brief(calls) } };
};
export const agents = createModule(process.env.MODEL_PROVIDER_ORIGIN);
