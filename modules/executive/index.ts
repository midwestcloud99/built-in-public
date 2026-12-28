// Executive Management: the investment case, its review against evidence, and the decision to scale, redesign or stop.
// The calculation is in value.ts, the published rules in rules.ts, and what is read from other modules in sources.ts.
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { Action, ErrorT } from '../../packages/contracts/index.ts';
import { body, event, judge, notFound, ok, recorded, refuse, type Ctx, type ModuleRoute, type PlatformModule, type Result } from '../../packages/module-kit/index.ts';
import type { PolicyResult } from '../../packages/security/policy.ts';
import { SHAPE } from './kept.ts';
import { sha256 } from '../../packages/security/credentials.ts';
import { log, newTraceId } from '../../packages/telemetry/index.ts';
import { Case, Review, SPECS, type ApprovalBody, type BaselineT, type CaseT, type ConfirmBody, type ContentT, type CostBody, type DecisionBody, type DecisionT, type ForecastT, type ProposeBody, type RemovedCostT, type ReviewT } from './contract.ts';
import { readAgents, readHistory } from './agents.ts';
import { noHistory, nothingObserved, Observations, RULES, type HistoryReader, type ObservationReader, type ObservationsT, type Scope } from './observations.ts';
import { compareTests, easierLimits, judgeAnswers, judgeResults, judgeTime, limitChanges } from './rules.ts';
import { readAgentVersions, readBaseline, readGaps, readRuns } from './sources.ts';
import { breakEven, calculate, exceedsRecords, sensitivity, type Inputs } from './value.ts';

const MAX_OPEN_COSTS = 10, VERSIONS_SHOWN = 50;
/** One change to cases, costs and decisions at a time in an organization, so each sees what the one before it saved. */
const takeTurn = (c: Ctx) => c.tx.query("SELECT pg_advisory_xact_lock(hashtextextended('executive:' || $1, 7408))", [c.who.tenantId]);
const MESSAGES: Record<string, string> = {
  not_awaiting_decision: 'This has already been decided.',
  history_unreadable: 'What this option did before could not be read, so it cannot be approved now. You can reject it, or try again later.',
  agent_unknown: 'An option names an agent version that is not in the register, or was replaced or suspended. Choose another one.',
  baseline_missing: 'There are no imported cases to compare with. An operator has to import them in the Data module first.',
  baseline_unreconciled: 'The imported records do not add up, so they cannot be a baseline. Check the totals in the Data module.',
  baseline_changed: 'The imported records changed. Look at the new baseline, then propose the case again.',
  exceeds_baseline: 'The eligible cases would take more time than all recorded cases together. Lower the share or the minutes.',
  case_changed: 'This case changed while you were looking. Read it again.',
  duplicate_benefit: 'Another approved case already counts these hours. The same hours cannot be freed twice.',
  no_net_benefit: 'The forecast shows no net gain, so the option cannot be approved. Reject the case, or have doing nothing proposed instead.',
  case_not_approved: 'Only an approved investment case can be decided on.',
  nothing_funded: 'The approved option is to do nothing, so there is nothing to decide or count.',
  evidence_missing: 'Results that this answer needs have not been measured yet.',
  rules_not_met: 'The published rules do not support this answer.',
  review_changed: 'The evidence changed while you were looking. Read the review again before you decide.',
  cost_not_removed_yet: 'A cost counts only once it is gone, so the date cannot be in the future.',
  duplicate_cost: 'This cost is already confirmed as removed. It cannot be counted twice.',
  too_many_costs: `${MAX_OPEN_COSTS} costs are already waiting for confirmation here. Someone must decide on those first.`,
};
/** Records the final answer once, and returns the refusal or null. `conflict` is a reason of this module, used only if the permission rules allow. */
async function settle(c: Ctx, action: Action, resourceId: string | null, verdict: PolicyResult, conflict: string | null = null): Promise<Result | null> {
  const final = verdict.allow && conflict ? { ...verdict, allow: false, reasonCode: conflict } : verdict, reason = final.reasonCode;
  await recorded(c, action, resourceId, final);
  if (final.allow) return null;
  return MESSAGES[reason] ? { status: 409, body: { error: { code: 'conflict', reason, message: MESSAGES[reason], correlationId: c.correlationId } } satisfies ErrorT } : refuse(c, 403, 'forbidden', reason);
}
/** Events hold IDs and hashes. What people typed stays in the module's own tables. */
const tell = (c: Ctx, type: string, initiativeId: string, data: Record<string, unknown>) => event(c, type, initiativeId, null, newTraceId(), data);
const plain = <T>(v: unknown) => JSON.parse(JSON.stringify(v)) as T;

const HEAD = `k.id, k.version, k.status, a.name AS author, k.author_id AS "authorId", k.created_at AS "createdAt", d.name AS "decidedBy", k.decided_at AS "decidedAt", k.reason, x.decision`;
/** The latest decision on case `k`. */
const LATEST = 'SELECT z.decision FROM investment_decision z WHERE z.case_id = k.id ORDER BY z.seq DESC LIMIT 1';
const FROM = `FROM investment_case k JOIN app_user a ON a.id = k.author_id LEFT JOIN app_user d ON d.id = k.decided_by LEFT JOIN LATERAL (${LATEST}) x ON true`;
type Row = { id: string; initiativeId: string; version: number; status: CaseT['status']; authorId: string; evidenceFrom: number | null; content: ContentT; baseline: BaselineT } & Record<string, unknown>;
const readCase = async (c: Ctx, id: string): Promise<Row | undefined> => (await c.tx.query(`SELECT ${HEAD}, k.initiative_id AS "initiativeId", i.title AS "initiativeTitle", i.problem, i.status AS "initiativeStatus", k.evidence_from::float8 AS "evidenceFrom", k.content, k.baseline ${FROM} JOIN initiative i ON i.id = k.initiative_id WHERE k.id = $1`, [id])).rows[0];
/** Every version that was ever in force, newest first. */
const everApproved = async (c: Ctx, initiativeId: string, upTo: number): Promise<{ thresholds: ContentT['thresholds'] }[]> =>
  (await c.tx.query(`SELECT content->'thresholds' AS thresholds FROM investment_case WHERE initiative_id = $1 AND version <= $2 AND decided_by IS NOT NULL AND status IN ('approved','replaced') ORDER BY version DESC`, [initiativeId, upTo])).rows;
/** Other initiatives in force that count the same hours. A stopped one no longer does. All cases use the same triage records, so there is only one kind of benefit. */
const alsoClaimed = async (c: Ctx, initiativeId: string): Promise<CaseT['alsoClaimedBy']> => (await c.tx.query(`SELECT k.id AS "caseId", i.title FROM investment_case k JOIN initiative i ON i.id = k.initiative_id LEFT JOIN LATERAL (${LATEST}) x ON true
  WHERE k.status = 'approved' AND k.initiative_id <> $1 AND x.decision IS DISTINCT FROM 'stop' AND k.content->'options'->((k.content->>'chosen')::int)->>'kind' <> 'do_nothing' ORDER BY k.created_at, k.id`, [initiativeId])).rows;

/** The other cases approved before this one, or up to now if it was not approved yet. */
const approvedBefore = async (c: Ctx, r: Row): Promise<{ title: string; version: number; thresholds: ContentT['thresholds'] }[]> =>
  (await c.tx.query(`SELECT i.title, k.version, k.content->'thresholds' AS thresholds FROM investment_case k JOIN initiative i ON i.id = k.initiative_id WHERE k.id <> $1 AND k.evidence_from < coalesce($2::bigint, 9223372036854775807) ORDER BY k.evidence_from`, [r.id, r.evidenceFrom])).rows;

const NOBODY = '00000000-0000-0000-0000-000000000000';
const chosenOf = (k: ContentT) => k.options[k.chosen]!;
const inputsOf = (k: ContentT, o: ContentT['options'][number]): Inputs => ({ volume: k.volume.value, eligiblePercent: k.eligiblePercent.value, minutesNow: k.minutesNow.value, minutesAfter: o.estimate?.minutesAfter.value ?? k.minutesNow.value, operatingHours: o.estimate?.operatingHours.value ?? 0 });
export function forecast(k: ContentT, recordedCases: number): ForecastT {
  const pick = chosenOf(k), inputs = inputsOf(k, pick), chosen = calculate(inputs);
  return {
    options: k.options.map((o, i) => ({ kind: o.kind, name: o.name, chosen: i === k.chosen, value: o.estimate || o.kind === 'do_nothing' ? calculate(inputsOf(k, o)) : null, monthlyCostCents: o.kind === 'do_nothing' ? 0 : o.estimate?.monthlyCostCents?.value ?? null })),
    chosen, atRecordedVolume: calculate({ ...inputs, volume: recordedCases }), breakEvenVolume: breakEven(inputs), sensitivity: pick.estimate ? sensitivity(inputs, recordedCases) : [], advice: chosen.sign > 0 ? 'build' : 'do_not_build', cashCents: 0,
    leftOut: [...k.leftOut, ...(pick.estimate && !pick.estimate.monthlyCostCents ? [`The monthly cost of "${pick.name}", because nobody knows it yet`] : [])],
  };
}
/** Reads from another module in a part of the transaction that can be undone, because a failed query would end all of it. Null if it failed. */
async function apart<T>(c: Ctx, what: string, work: () => Promise<T>): Promise<{ result: T } | null> {
  await c.tx.query('SAVEPOINT reading');
  try { const result = await work(); await c.tx.query('RELEASE SAVEPOINT reading'); return { result }; } catch (x) {
    await c.tx.query('ROLLBACK TO SAVEPOINT reading'); log('api', `${what} could not be read`, { correlationId: c.correlationId, error: x instanceof Error ? x.name : 'unknown' }); return null;
  }
}
async function observe(c: Ctx, read: ObservationReader, initiativeId: string, scope: Scope): Promise<{ o: ObservationsT | null; unreadable: boolean }> {
  const answered = await apart(c, 'Results', () => read(c.tx, initiativeId, scope)), parsed = answered?.result ? Observations.safeParse(answered.result) : null;
  return { o: parsed?.data ?? null, unreadable: !answered || parsed?.success === false };
}
async function detail(c: Ctx, r: Row, now: BaselineT, history: HistoryReader): Promise<CaseT> {
  const { rows: versions } = await c.tx.query(`SELECT ${HEAD} ${FROM} WHERE k.initiative_id = $1 ORDER BY k.version DESC LIMIT ${VERSIONS_SHOWN}`, [r.initiativeId]);
  const [before] = await everApproved(c, r.initiativeId, r.version - 1), pick = chosenOf(r.content), used = r.content.options.flatMap(o => o.uses && o.uses !== RULES ? [o.uses] : []), whole = { ...r, baselineCurrent: now.hash === r.baseline.hash, forecast: forecast(r.content, r.baseline.cases), thresholdChanges: limitChanges(before?.thresholds, r.content.thresholds), easierLimits: easierLimits(r.content.thresholds, await approvedBefore(c, r)), agents: await readAgentVersions(c.tx, used), pastFailures: pick.kind === 'do_nothing' ? [] : (await apart(c, 'What an option did before', () => history(c.tx, r.initiativeId, pick.uses ?? null)))?.result ?? null, alsoClaimedBy: await alsoClaimed(c, r.initiativeId), versions };
  // What an approver has to read. Not the status, or the hash would change by approving.
  const { id, version, authorId, content, baseline, baselineCurrent, forecast: f, thresholdChanges, easierLimits: easier, agents, pastFailures, alsoClaimedBy } = whole;
  return Case.parse(plain({ ...whole, seen: sha256(JSON.stringify([id, version, authorId, content, baseline, baselineCurrent, f, thresholdChanges, easier, agents, pastFailures, alsoClaimedBy])) }));
}
const COST = `SELECT r.id, r.initiative_id AS "initiativeId", r.name, r.reference, r.reference_key AS key, r.monthly_cents::float8 AS "monthlyCents", to_char(r.removed_on, 'YYYY-MM-DD') AS "removedOn", r.status, a.name AS author, r.author_id AS "authorId", d.name AS "decidedBy", r.decided_at AS "decidedAt", r.reason, r.created_at AS "createdAt"
  FROM removed_cost r JOIN app_user a ON a.id = r.author_id LEFT JOIN app_user d ON d.id = r.decided_by`;
type Cost = RemovedCostT & { initiativeId: string; key: string };
const readCost = async (c: Ctx, id: string): Promise<Cost | undefined> => (await c.tx.query(`${COST} WHERE r.id = $1`, [id])).rows[0];
const confirmedAlready = async (c: Ctx, id: string) => !!(await c.tx.query("SELECT 1 FROM removed_cost o JOIN removed_cost r ON r.id = $1 WHERE o.status = 'confirmed' AND o.reference_key = r.reference_key AND o.id <> r.id", [id])).rowCount;

/** Which work may count for a version, as places in the order of events and never as times. A version with the same limits, asking for the same thing, goes on with the evidence of the one before it. Anything else starts over, and so does a version after a decision. */
async function evidenceOf(c: Ctx, r: Row): Promise<{ from: number; renewed: number; redesigns: number }> {
  const { rows } = await c.tx.query(`SELECT k.evidence_from::float8 AS "from", k.content, ARRAY(SELECT x.decision FROM investment_decision x WHERE x.case_id = k.id) AS decisions FROM investment_case k WHERE k.initiative_id = $1 AND k.version <= $2 AND k.evidence_from IS NOT NULL ORDER BY k.version DESC`, [r.initiativeId, r.version]);
  const asks = (k: ContentT) => JSON.stringify([limitChanges(r.content.thresholds, k.thresholds).length, chosenOf(k).kind, chosenOf(k).uses ?? null]), last = rows.findIndex((x, i) => i > 0 && x.decisions.includes('redesign')), redesigns = rows.filter((x, i) => i > 0 && x.decisions.includes('redesign')).length;
  // Never approved: nothing can have been done under it.
  if (r.evidenceFrom === null) return { from: Number.MAX_SAFE_INTEGER, renewed: last > 0 ? rows[last - 1].from : 0, redesigns };
  let n = 0; while (rows[n + 1] && !rows[n + 1].decisions.length && asks(rows[n + 1].content) === asks(r.content)) n++;
  return { from: rows[n].from, renewed: last > 0 ? rows[last - 1].from : 0, redesigns };
}
/** What the sponsor sees, as one text and its hash. Numbers that were observed and numbers that were forecast are kept in separate places and never added. */
async function review(c: Ctx, r: Row, read: ObservationReader, history: HistoryReader) {
  const now = await readBaseline(c.tx), k = await detail(c, r, now.baseline, history), pick = chosenOf(k.content), ai = pick.kind === 'ai_assisted', { from, renewed, redesigns } = await evidenceOf(c, r);
  // Without a named agent version, none can match. For another kind of option every agent is looked at, because none should be at work.
  const seen = await observe(c, read, r.initiativeId, { from, agentVersionId: ai ? pick.uses ?? NOBODY : null }), { o } = seen, unreadable = seen.unreadable || k.pastFailures === null;
  const time = judgeTime(pick, o, now.cases, from, renewed), { observed } = time, checks = judgeResults(k.content, o, (k.pastFailures ?? []).filter(f => seen.unreadable || (f.initiativeId !== null && f.initiativeId !== r.initiativeId)), time, from, [...now.cases.values()].filter(x => x.classification === 'restricted').length, seen.unreadable);
  const gaps = await readGaps(c.tx, { kind: pick.kind, agent: k.agents.find(a => a.id === pick.uses) ?? null, otherAgent: !ai && !!o?.runs.some(x => x.approach === 'ai_assisted' && x.started > 0), initiativeApproved: k.initiativeStatus === 'approved', unreadable, balanced: now.baseline.balanced, baselineCurrent: k.baselineCurrent, held: now.held, quarantined: now.quarantined });
  const critical = k.content.risks.filter(x => x.open && x.severity === 'critical').map(x => `Open critical risk: ${x.text}`);
  const costs: Cost[] = (await c.tx.query(`${COST} WHERE r.initiative_id = $1 ORDER BY r.reference_key, r.id`, [r.initiativeId])).rows;
  const text = JSON.stringify(Review.parse(plain({
    case: k, baselineNow: now.baseline, checks, tests: compareTests(k.content, o, from), observed, modelCost: o?.cost ?? null, outcomes: o?.runs.flatMap(x => x.outcomes ? [{ approach: x.approach, ...x.outcomes }] : []) ?? null, runs: await readRuns(c.tx, r.initiativeId),
    removedCosts: costs, cashRemovedCents: costs.filter(x => x.status === 'confirmed').reduce((s, x) => s + x.monthlyCents, 0), gaps, ...judgeAnswers(pick.kind, checks, observed, [...critical, ...gaps.filter(g => g.blocks).map(g => g.text)], redesigns), unreadable,
  } satisfies { [K in keyof ReviewT]: unknown })));
  return { text, seen: sha256(text), review: JSON.parse(text) as ReviewT };
}
const DECIDED = `x.id, x.case_id AS "caseId", k.version, x.decision, x.reason, u.name AS "decidedBy", x.decided_at AS "decidedAt", x.seen`, DECISIONS = 'FROM investment_decision x JOIN investment_case k ON k.id = x.case_id JOIN app_user u ON u.id = x.decided_by';
/** Reads nothing of today's case, evidence or rules, and does not look inside the kept text. */
const decisionOf = async (c: Ctx, id: string): Promise<DecisionT | undefined> => {
  const { rows: [x] } = await c.tx.query(`SELECT ${DECIDED}, i.title AS "initiativeTitle", x.review AS kept, x.shape ${DECISIONS} JOIN initiative i ON i.id = k.initiative_id WHERE x.id = $1`, [id]);
  if (!x) return undefined;
  const { shape, ...rest } = x; return { ...rest, intact: sha256(x.kept) === x.seen, current: shape === SHAPE };
};

/** `read` supplies what was observed. Without one, nothing has been measured. */
export const createExecutive = (read: ObservationReader = nothingObserved, history: HistoryReader = noHistory): PlatformModule => ({ name: 'executive', routes: [
  { spec: SPECS.overview, action: 'investment.read', handler: async c => {
    // Those with a case first, so many new proposals cannot push a funded one off the list.
    const { rows } = await c.tx.query(`SELECT i.id, i.title, i.status FROM initiative i ORDER BY EXISTS (SELECT 1 FROM investment_case k WHERE k.initiative_id = i.id AND k.status IN ('proposed','approved')) DESC, i.created_at DESC, i.id LIMIT 200`);
    const { rows: heads } = await c.tx.query(`SELECT * FROM (SELECT ${HEAD}, k.initiative_id AS "initiativeId", row_number() OVER (PARTITION BY k.initiative_id ORDER BY k.version DESC) AS n ${FROM} WHERE k.initiative_id = ANY($1)) y WHERE n = 1 OR status IN ('proposed','approved') ORDER BY version DESC`, [rows.map(r => r.id)]);
    const find = (id: string, status?: string) => heads.find(h => h.initiativeId === id && (!status || h.status === status)) ?? null;
    return ok({ initiatives: rows.map(r => ({ ...r, open: find(r.id, 'proposed'), approved: find(r.id, 'approved'), latest: find(r.id) })), baseline: (await readBaseline(c.tx)).baseline, agents: await readAgentVersions(c.tx) });
  } },
  { spec: SPECS.case, action: 'investment.read', handler: async c => { const r = await readCase(c, c.id); return r ? ok(await detail(c, r, (await readBaseline(c.tx)).baseline, history)) : notFound(c, 'investment.read', c.id); } },
  { spec: SPECS.propose, action: 'investment.propose', handler: async c => {
    const b = body<typeof ProposeBody>(c), id = randomUUID();
    await takeTurn(c);
    if (!(await c.tx.query('SELECT 1 FROM initiative WHERE id = $1', [b.initiativeId])).rowCount) return notFound(c, 'investment.propose', b.initiativeId);
    const verdict = await judge(c, 'investment.propose'), { baseline } = await readBaseline(c.tx), { rows: [last] } = await c.tx.query('SELECT id, version FROM investment_case WHERE initiative_id = $1 ORDER BY version DESC LIMIT 1', [b.initiativeId]);
    const agents = b.content.options.flatMap(o => o.uses && o.uses !== RULES ? [o.uses] : []), usable = (await readAgentVersions(c.tx, agents)).filter(a => a.status === 'candidate' || a.status === 'active');
    const refused = await settle(c, 'investment.propose', id, verdict, (last?.id ?? null) !== b.after ? 'case_changed' : usable.length < agents.length ? 'agent_unknown' : !baseline.cases ? 'baseline_missing' : !baseline.balanced ? 'baseline_unreconciled' : baseline.hash !== b.baseline ? 'baseline_changed'
      : exceedsRecords({ eligiblePercent: b.content.eligiblePercent.value, minutesNow: b.content.minutesNow.value }, baseline.triageMinutes, baseline.cases) ? 'exceeds_baseline' : null);
    if (refused) return refused;
    await c.tx.query("UPDATE investment_case SET status = 'replaced' WHERE initiative_id = $1 AND status = 'proposed'", [b.initiativeId]);
    await c.tx.query('INSERT INTO investment_case (id, tenant_id, initiative_id, version, content, baseline, author_id) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, c.who.tenantId, b.initiativeId, (last?.version ?? 0) + 1, JSON.stringify(b.content), JSON.stringify(baseline), c.who.userId]);
    await tell(c, 'investment.proposed', b.initiativeId, { caseId: id, version: (last?.version ?? 0) + 1, baselineHash: baseline.hash, policyVersion: verdict.policyVersion });
    return ok(await detail(c, (await readCase(c, id))!, baseline, history), 201);
  } },
  { spec: SPECS.approval, action: 'investment.approve', handler: async c => {
    const b = body<typeof ApprovalBody>(c);
    await takeTurn(c);
    const r = await readCase(c, c.id);
    if (!r) return notFound(c, 'investment.approve', c.id);
    const { baseline } = await readBaseline(c.tx), k = await detail(c, r, baseline, history), funded = chosenOf(r.content).kind !== 'do_nothing';
    const verdict = await judge(c, 'investment.approve', { id: r.id, author: r.authorId, status: r.status, reason: b.reason });
    const refused = await settle(c, 'investment.approve', c.id, verdict, b.approve && !baseline.balanced ? 'baseline_unreconciled' : b.approve && !k.baselineCurrent ? 'baseline_changed' : k.seen !== b.seen ? 'case_changed' : b.approve && k.pastFailures === null ? 'history_unreadable'
      : b.approve && funded && k.alsoClaimedBy.length ? 'duplicate_benefit' : b.approve && funded && k.forecast.advice !== 'build' ? 'no_net_benefit' : null);
    if (refused) return refused;
    if (b.approve) await c.tx.query("UPDATE investment_case SET status = 'replaced' WHERE initiative_id = $1 AND status = 'approved'", [r.initiativeId]);
    await c.tx.query('UPDATE investment_case SET status = $2, decided_by = $3, decided_at = clock_timestamp(), reason = $4, seen = $5 WHERE id = $1', [c.id, b.approve ? 'approved' : 'rejected', c.who.userId, b.reason, b.seen]);
    await tell(c, b.approve ? 'investment.approved' : 'investment.rejected', r.initiativeId, { caseId: c.id, version: r.version, seen: b.seen, policyVersion: verdict.policyVersion });
    return ok(await detail(c, (await readCase(c, c.id))!, baseline, history));
  } },
  { spec: SPECS.review, action: 'investment.read', handler: async c => {
    const r = await readCase(c, c.id);
    if (!r) return notFound(c, 'investment.read', c.id);
    const { review: shown, seen } = await review(c, r, read, history);
    return ok({ review: shown, seen });
  } },
  { spec: SPECS.decisions, action: 'investment.read', handler: async c => {
    if (!(await c.tx.query('SELECT 1 FROM initiative WHERE id = $1', [c.id])).rowCount) return notFound(c, 'investment.read', c.id);
    return ok({ initiativeId: c.id, items: (await c.tx.query(`SELECT ${DECIDED} ${DECISIONS} WHERE k.initiative_id = $1 ORDER BY x.seq DESC`, [c.id])).rows });
  } },
  { spec: SPECS.decided, action: 'investment.read', handler: async c => { const d = await decisionOf(c, c.id); return d ? ok(d) : notFound(c, 'investment.read', c.id); } },
  { spec: SPECS.decision, action: 'investment.decide', handler: async c => {
    const b = body<typeof DecisionBody>(c), id = randomUUID();
    await takeTurn(c);
    const r = await readCase(c, c.id);
    if (!r) return notFound(c, 'investment.decide', c.id);
    const now = await review(c, r, read, history), before = (r.decision as DecisionT['decision'] | null) ?? 'none', open = before === 'none' || (before !== 'stop' && b.decision === 'stop'), changed = open && r.status === 'approved' && now.seen !== b.seen;
    // If the evidence changed, that is the reason to give: the rules may allow something else than the person saw.
    const verdict = await judge(c, 'investment.decide', { id: r.id, status: r.status, decision: b.decision, before, support: changed ? 'supported' : now.review.answers[b.decision].support, reason: b.reason });
    const refused = await settle(c, 'investment.decide', c.id, verdict, changed ? 'review_changed' : null);
    if (refused) return refused;
    await c.tx.query('INSERT INTO investment_decision (id, tenant_id, case_id, decision, reason, review, seen, decided_by, shape) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [id, c.who.tenantId, c.id, b.decision, b.reason, now.text, now.seen, c.who.userId, SHAPE]);
    await tell(c, 'investment.decided', r.initiativeId, { caseId: c.id, decisionId: id, version: r.version, decision: b.decision, before, seen: now.seen, policyVersion: verdict.policyVersion });
    return ok(await decisionOf(c, id));
  } },
  { spec: SPECS.cost, action: 'investment.propose', handler: async c => {
    const b = body<typeof CostBody>(c), id = randomUUID();
    await takeTurn(c);
    const r = await readCase(c, c.id);
    if (!r) return notFound(c, 'investment.propose', c.id);
    const verdict = await judge(c, 'investment.propose'), { rows: [f] } = await c.tx.query(`SELECT $1::date > (now() AT TIME ZONE 'UTC')::date AS future, (SELECT count(*)::int FROM removed_cost WHERE initiative_id = $2 AND status = 'proposed') AS open,
      EXISTS (SELECT 1 FROM removed_cost WHERE status = 'confirmed' AND reference_key = lower(regexp_replace($3, '[^[:alnum:]]+', '', 'g'))) AS taken`, [b.removedOn, r.initiativeId, b.reference]);
    const refused = await settle(c, 'investment.propose', id, verdict, r.status !== 'approved' ? 'case_not_approved' : chosenOf(r.content).kind === 'do_nothing' ? 'nothing_funded' : f.future ? 'cost_not_removed_yet' : f.taken ? 'duplicate_cost' : f.open >= MAX_OPEN_COSTS ? 'too_many_costs' : null);
    if (refused) return refused;
    await c.tx.query('INSERT INTO removed_cost (id, tenant_id, initiative_id, name, reference, monthly_cents, removed_on, author_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, c.who.tenantId, r.initiativeId, b.name, b.reference, b.monthlyCents, b.removedOn, c.who.userId]);
    await tell(c, 'investment.cost_recorded', r.initiativeId, { costId: id, policyVersion: verdict.policyVersion });
    return ok(await readCost(c, id), 201);
  } },
  { spec: SPECS.confirm, action: 'investment.approve', handler: async c => {
    const b = body<typeof ConfirmBody>(c);
    await takeTurn(c);
    const r = await readCost(c, c.id);
    if (!r) return notFound(c, 'investment.approve', c.id);
    const verdict = await judge(c, 'investment.approve', { id: r.id, author: r.authorId, status: r.status, reason: b.reason }), refused = await settle(c, 'investment.approve', c.id, verdict, b.confirm && await confirmedAlready(c, c.id) ? 'duplicate_cost' : null);
    if (refused) return refused;
    await c.tx.query('UPDATE removed_cost SET status = $2, decided_by = $3, decided_at = clock_timestamp(), reason = $4 WHERE id = $1', [c.id, b.confirm ? 'confirmed' : 'rejected', c.who.userId, b.reason]);
    await tell(c, b.confirm ? 'investment.cost_confirmed' : 'investment.cost_rejected', r.initiativeId, { costId: c.id, policyVersion: verdict.policyVersion });
    return ok(await readCost(c, c.id));
  } },
] satisfies ModuleRoute[] });
export const executive = createExecutive(readAgents, readHistory);
