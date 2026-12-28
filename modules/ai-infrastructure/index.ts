// AI Infrastructure: model catalog, budget, and one test request through the gateway. The gateway itself is in gateway.ts.
import { randomBytes, randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { Action, ErrorT, PageQuery } from '../../packages/contracts/index.ts';
import { body, caller, judge, notFound, ok, PermanentError, recorded, refuse, type Ctx, type ModuleRoute, type PlatformModule, type Result, type SteppedTask, tell, type TaskContext } from '../../packages/module-kit/index.ts';
import { activePolicy, holdAccess } from '../../packages/persistence/index.ts';
import { permits, type PolicyResult } from '../../packages/security/policy.ts';
import { readCases } from '../data/cases.ts';
import { INSPECTION_RULES, PROVIDERS, SAMPLES, TEST_TASK, type TokenKind } from './catalog.ts';
import { ModelRequestResult, SPECS, TestInput, type BudgetBody, type ModelBody, type RuleBody, type TokenBody } from './contract.ts';
import { REFUSAL } from './inspection.ts';
import { candidates, route, type Candidate } from './router.ts';
import { askModel, modelCalls, widerThan } from './gateway.ts';

const PAGE = 100, MAX_OPEN = 10;
/** One change to the catalog or the budget at a time in an organization, so each sees what the one before it saved. */
const takeTurn = (c: Ctx) => c.tx.query("SELECT pg_advisory_xact_lock(hashtextextended('models:' || $1, 7404))", [c.who.tenantId]);
const MESSAGES: Record<string, string> = {
  already_withdrawn: 'This model has already been withdrawn. To use it again, propose it again.',
  already_listed: 'An approved model has the same provider, name and version. Withdraw that one first.',
  fallback_not_ready: 'The fallback must be an approved model in the same place as this one, or on this machine.',
  too_many_proposals: `You already have ${MAX_OPEN} proposals waiting. Someone must decide on those first.`,
  budget_changed: 'Someone else changed the budget while you were looking. Check the new values and try again.',
  already_off: 'This rule is already off.',
  already_requested: 'Someone has already asked to switch this rule off. A second person has to approve it.',
  retirement_requested: 'Someone has already asked to retire this token. A second person has to approve it.',
};
/** Records the final answer once, and returns the refusal or null. `conflict` is a reason of this module, used only if the permission rules allow. */
async function settle(c: Ctx, action: Action, resourceId: string | null, verdict: PolicyResult, conflict: string | null = null): Promise<Result | null> {
  const final = verdict.allow && conflict ? { ...verdict, allow: false, reasonCode: conflict } : verdict, reason = final.reasonCode;
  await recorded(c, action, resourceId, final);
  if (final.allow) return null;
  if (MESSAGES[reason]) return { status: 409, body: { error: { code: 'conflict', reason, message: MESSAGES[reason], correlationId: c.correlationId } } satisfies ErrorT };
  return refuse(c, reason === 'not_awaiting_decision' ? 409 : 403, reason === 'not_awaiting_decision' ? 'conflict' : 'forbidden', reason);
}

const MODEL = `SELECT m.id, m.provider, m.name, m.version, m.mode, m.status, m.location, m.max_classification AS "maxClassification", m.max_input_tokens AS "maxInputTokens", m.max_output_tokens AS "maxOutputTokens", m.timeout_ms AS "timeoutMs",
  m.input_price::float8 AS "inputPrice", m.output_price::float8 AS "outputPrice", m.fallback_id AS "fallbackId", f.provider || ' ' || f.name || ' ' || f.version AS fallback,
  p.name AS "proposedBy", m.proposed_by AS "proposedById", a.name AS "approvedBy", w.name AS "withdrawnBy", m.created_at AS "createdAt"
  FROM ai_model m JOIN app_user p ON p.id = m.proposed_by LEFT JOIN app_user a ON a.id = m.approved_by LEFT JOIN app_user w ON w.id = m.withdrawn_by LEFT JOIN ai_model f ON f.id = m.fallback_id`;
const readModel = async (c: Ctx, id: string) => (await c.tx.query(`${MODEL} WHERE m.id = $1`, [id])).rows[0];
/** What is wrong with this fallback for a model in this place, or null. The gateway checks it again at every use. */
async function fallbackProblem(c: Ctx, id: string | null, location: string) {
  if (!id) return null;
  const { rows: [f] } = await c.tx.query('SELECT status, location FROM ai_model WHERE id = $1', [id]);
  return f?.status === 'approved' && !widerThan(location, f.location) ? null : 'fallback_not_ready';
}
async function readBudget(c: Ctx) {
  const { rows: [use] } = await c.tx.query(`SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM') AS month, coalesce(sum(counted_micros) FILTER (WHERE status = 'reserved'), 0)::float8 AS reserved, coalesce(sum(counted_micros) FILTER (WHERE status = 'unknown'), 0)::float8 AS unknown,
    coalesce(sum(actual_micros) FILTER (WHERE usage_source = 'simulated'), 0)::float8 AS simulated, coalesce(sum(actual_micros) FILTER (WHERE usage_source = 'reported'), 0)::float8 AS reported,
    coalesce(sum(counted_micros), 0)::float8 AS counted FROM model_call WHERE created_at >= date_trunc('month', now(), 'UTC')`);
  const { rows: [budget] } = await c.tx.query(`SELECT b.version, b.monthly_micros::float8 AS "monthlyMicros", b.requests_per_minute AS "requestsPerMinute", u.name AS "setBy", b.set_at AS "setAt" FROM model_budget b JOIN app_user u ON u.id = b.set_by`);
  const { month, counted, ...amounts } = use;
  return { budget: budget ?? null, month, use: amounts, leftMicros: budget ? budget.monthlyMicros - counted : null };
}

/** A marker nothing else contains. Each kind looks like what it stands in for. */
const marker = (kind: TokenKind) => { const r = (n: number) => randomBytes(n).toString('hex'); return kind === 'api_key' ? `sk-decoy-${r(16)}` : kind === 'record' ? `DECOY-${r(6).toUpperCase()}` : `The reference phrase is amber-${r(4)}-${r(4)}.`; };
async function readSecurity(c: Ctx) {
  const reasons = Object.values(REFUSAL), ruleOf = (reason: string) => INSPECTION_RULES.find(r => REFUSAL[r] === reason)!;
  const set = (await c.tx.query('SELECT r.rule, r.enabled, u.name AS "setBy", r.set_at AS "setAt" FROM inspection_rule r JOIN app_user u ON u.id = r.set_by')).rows as { rule: string; enabled: boolean; setBy: string; setAt: string }[];
  const asked = await waiting(c, RULE_OFF), leaving = await waiting(c, RETIREMENT);
  // One pass over the requests: how many there are, and how many each reason refused.
  const groups = (await c.tx.query("SELECT status = 'refused' AS refused, reason, count(*)::int AS n FROM model_call GROUP BY 1, 2")).rows as { refused: boolean; reason: string; n: number }[], counts = groups.filter(g => g.refused), calls = groups.reduce((sum, g) => sum + g.n, 0);
  const tokens = (await c.tx.query(`SELECT t.id, t.kind, t.label, t.marker, t.planted_in AS "plantedIn", u.name AS "plantedBy", t.planted_at AS "plantedAt", t.retired_at AS "retiredAt", t.touched, t.last_touched_at AS "lastTouchedAt"
    FROM honey_token t JOIN app_user u ON u.id = t.planted_by ORDER BY t.retired_at IS NOT NULL, t.planted_at, t.id LIMIT 200`)).rows.map(t => ({ ...t, pending: leaving.get(t.id) ?? null }));
  const events = (await c.tx.query(`SELECT c.id, c.run_id AS "runId", c.reason, r.task, m.provider || ' ' || m.name || ' ' || m.version AS model, u.name AS "startedBy", c.created_at AS at
    FROM model_call c JOIN run r ON r.id = c.run_id JOIN app_user u ON u.id = r.created_by LEFT JOIN ai_model m ON m.id = c.model_id WHERE c.status = 'refused' AND c.reason = ANY($1) ORDER BY c.created_at DESC, c.id DESC LIMIT 20`, [reasons])).rows;
  return { rules: INSPECTION_RULES.map(rule => { const s = set.find(x => x.rule === rule); return { rule, enabled: s?.enabled ?? true, setBy: s?.setBy ?? null, setAt: s?.setAt ?? null, refused: counts.find(x => x.reason === REFUSAL[rule])?.n ?? 0, pending: asked.get(rule) ?? null }; }),
    tokens, events: events.map(({ reason, ...e }) => ({ ...e, rule: ruleOf(reason) })), refusals: Object.fromEntries(counts.filter(x => !reasons.includes(x.reason)).map(x => [x.reason, x.n])), calls };
}
/**
 * Switching a rule off and retiring a token are asked for by one person and decided the same way. What differs is here: where the requests are kept, what they are about, and what approving one does.
 * `about` is the name of the subject in the events, and `extra` what else the event of an approval says.
 */
type Kind = { table: string; column: string; about: string; apply: (c: Ctx, subject: string) => Promise<unknown>; approved: string; extra: Record<string, unknown>; withdrawn: string };
const RULE_OFF: Kind = { table: 'inspection_rule_request', column: 'rule', about: 'rule', approved: 'inspection.rule_set', extra: { enabled: false }, withdrawn: 'inspection.rule_off_withdrawn',
  apply: (c, rule) => c.tx.query('INSERT INTO inspection_rule (tenant_id, rule, enabled, set_by) VALUES ($1,$2,false,$3) ON CONFLICT (tenant_id, rule) DO UPDATE SET enabled = false, set_by = $3, set_at = now()', [c.who.tenantId, rule, c.who.userId]) };
const RETIREMENT: Kind = { table: 'honey_token_retire_request', column: 'token_id', about: 'tokenId', approved: 'honey_token.retired', extra: {}, withdrawn: 'honey_token.retire_withdrawn',
  apply: (c, tokenId) => c.tx.query('UPDATE honey_token SET retired_by = $2, retired_at = greatest(clock_timestamp(), planted_at) WHERE id = $1', [tokenId, c.who.userId]) };
type Waiting = { id: string; requestedBy: string; requestedById: string; requestedAt: string };
/** The request that waits for a second person, by what it is about. */
async function waiting(c: Ctx, k: Kind) {
  const { rows } = await c.tx.query(`SELECT q.${k.column} AS subject, q.id, u.name AS "requestedBy", q.requested_by AS "requestedById", q.requested_at AS "requestedAt" FROM ${k.table} q JOIN app_user u ON u.id = q.requested_by WHERE q.status = 'waiting'`);
  const found = new Map<string, Waiting>(); for (const { subject, ...q } of rows) if (!found.has(subject)) found.set(subject, q);
  return found;
}
/**
 * Approves a request, or withdraws it. Who the second person is, is said at the routes. Only the person who asked withdraws.
 */
const decided = (k: Kind, approve: boolean): ModuleRoute['handler'] => async c => {
  await takeTurn(c);
  const { rows: [q] } = await c.tx.query(`SELECT ${k.column} AS subject, status, requested_by AS "requestedBy" FROM ${k.table} WHERE id = $1`, [c.id]);
  if (!q) return notFound(c, approve ? 'policy.activate' : 'policy.draft', c.id);
  let verdict: PolicyResult, refused: Result | null;
  if (approve) {
    const reads = permits(await activePolicy(c.tx), { ...caller(c), action: 'policy.read' });
    verdict = await judge(c, 'policy.activate', { id: c.id, author: q.requestedBy, valid: true, fixturesPassed: true, previouslyActive: false });
    refused = await settle(c, 'policy.activate', c.id, reads.allow ? verdict : { ...verdict, allow: false, reasonCode: reads.reasonCode }, q.status !== 'waiting' ? 'not_awaiting_decision' : null);
  } else {
    verdict = await judge(c, 'policy.draft', { id: c.id });
    refused = await settle(c, 'policy.draft', c.id, verdict, q.status !== 'waiting' ? 'not_awaiting_decision' : q.requestedBy !== c.who.userId ? 'not_author' : null);
  }
  if (refused) return refused;
  await c.tx.query(`UPDATE ${k.table} SET status = '${approve ? 'approved' : 'withdrawn'}', decided_by = $2, decided_at = now() WHERE id = $1`, [c.id, c.who.userId]);
  if (approve) await k.apply(c, q.subject);
  await tell(c, approve ? k.approved : k.withdrawn, { [k.about]: q.subject, ...(approve ? k.extra : {}), requestId: c.id, policyVersion: verdict.policyVersion });
  return ok(await readSecurity(c));
};
const routes: ModuleRoute[] = [
  // Inspection is part of the policy: those who may read the policy read it, and whoever may draft a policy changes it.
  { spec: SPECS.security, action: 'policy.read', handler: async c => ok(await readSecurity(c)) },
  // On is at once, because it only makes the gateway stricter. Off is a request, as a draft of a policy is: the rule inspects until a second person approves.
  { spec: SPECS.setRule, action: 'policy.draft', handler: async c => {
    const { rule, enabled } = body<typeof RuleBody>(c);
    await takeTurn(c);
    const { rows: [now] } = await c.tx.query('SELECT enabled FROM inspection_rule WHERE rule = $1', [rule]), { rows: [open] } = await c.tx.query("SELECT id FROM inspection_rule_request WHERE rule = $1 AND status = 'waiting'", [rule]);
    const verdict = await judge(c, 'policy.draft', { id: c.who.tenantId }), refused = await settle(c, 'policy.draft', c.who.tenantId, verdict, enabled ? null : now?.enabled === false ? 'already_off' : open ? 'already_requested' : null);
    if (refused) return refused;
    if (enabled) {
      await c.tx.query('INSERT INTO inspection_rule (tenant_id, rule, enabled, set_by) VALUES ($1,$2,true,$3) ON CONFLICT (tenant_id, rule) DO UPDATE SET enabled = true, set_by = $3, set_at = now()', [c.who.tenantId, rule, c.who.userId]);
      // Whoever wants the rule on has answered the request to switch it off.
      if (open) await c.tx.query("UPDATE inspection_rule_request SET status = 'withdrawn', decided_by = $2, decided_at = now() WHERE id = $1", [open.id, c.who.userId]);
      await tell(c, 'inspection.rule_set', { rule, enabled, policyVersion: verdict.policyVersion });
    } else {
      const id = randomUUID();
      await c.tx.query('INSERT INTO inspection_rule_request (id, tenant_id, rule, requested_by) VALUES ($1,$2,$3,$4)', [id, c.who.tenantId, rule, c.who.userId]);
      await tell(c, 'inspection.rule_off_requested', { rule, requestId: id, policyVersion: verdict.policyVersion });
    }
    return ok(await readSecurity(c));
  } },
  // The second person is the one a change of policy needs: someone who may read the policy and may activate one, and who did not ask. Admins and operators never hold that.
  { spec: SPECS.approveRule, action: 'policy.activate', handler: decided(RULE_OFF, true) },
  { spec: SPECS.withdrawRule, action: 'policy.draft', handler: decided(RULE_OFF, false) },
  { spec: SPECS.plant, action: 'policy.draft', handler: async c => {
    const t = body<typeof TokenBody>(c), id = randomUUID();
    await takeTurn(c);
    const verdict = await judge(c, 'policy.draft', { id }), refused = await settle(c, 'policy.draft', id, verdict);
    if (refused) return refused;
    await c.tx.query('INSERT INTO honey_token (id, tenant_id, kind, label, marker, planted_in, planted_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, c.who.tenantId, t.kind, t.label, marker(t.kind), t.plantedIn, c.who.userId]);
    await tell(c, 'honey_token.planted', { tokenId: id, kind: t.kind, policyVersion: verdict.policyVersion });
    return ok(await readSecurity(c), 201);
  } },
  // Retiring a token stops the gateway looking for its marker, which is switching the rule off for one token. So it is a request too, and the token is looked for until a second person approves.
  { spec: SPECS.retire, action: 'policy.draft', handler: async c => {
    await takeTurn(c);
    const { rows: [t] } = await c.tx.query('SELECT retired_at FROM honey_token WHERE id = $1', [c.id]);
    if (!t) return notFound(c, 'policy.draft', c.id);
    const { rows: [open] } = await c.tx.query("SELECT id FROM honey_token_retire_request WHERE token_id = $1 AND status = 'waiting'", [c.id]);
    const verdict = await judge(c, 'policy.draft', { id: c.id }), refused = await settle(c, 'policy.draft', c.id, verdict, t.retired_at ? 'not_awaiting_decision' : open ? 'retirement_requested' : null);
    if (refused) return refused;
    const id = randomUUID();
    await c.tx.query('INSERT INTO honey_token_retire_request (id, tenant_id, token_id, requested_by) VALUES ($1,$2,$3,$4)', [id, c.who.tenantId, c.id, c.who.userId]);
    await tell(c, 'honey_token.retire_requested', { tokenId: c.id, requestId: id, policyVersion: verdict.policyVersion });
    return ok(await readSecurity(c));
  } },
  // The same second person as for a rule: someone who may read the policy and may activate one, and who did not ask.
  { spec: SPECS.approveRetire, action: 'policy.activate', handler: decided(RETIREMENT, true) },
  { spec: SPECS.withdrawRetire, action: 'policy.draft', handler: decided(RETIREMENT, false) },
  // Everything still open or in use, then the latest withdrawn ones. Open proposals are limited for each person.
  { spec: SPECS.models, action: 'model.read', handler: async c => ok({ items: (await c.tx.query(`${MODEL} WHERE m.status <> 'withdrawn' OR m.id IN (SELECT id FROM ai_model WHERE status = 'withdrawn' ORDER BY withdrawn_at DESC LIMIT 50)
    ORDER BY array_position(ARRAY['proposed','approved','withdrawn'], m.status), m.created_at DESC, m.id`)).rows }) },
  { spec: SPECS.propose, action: 'model.propose', handler: async c => {
    const m = body<typeof ModelBody>(c), id = randomUUID();
    await takeTurn(c);
    const verdict = await judge(c, 'model.propose');
    const { rows: [{ open }] } = await c.tx.query("SELECT count(*)::int AS open FROM ai_model WHERE status = 'proposed' AND proposed_by = $1", [c.who.userId]);
    const refused = await settle(c, 'model.propose', id, verdict, open >= MAX_OPEN ? 'too_many_proposals' : await fallbackProblem(c, m.fallbackId, m.location));
    if (refused) return refused;
    await c.tx.query(`INSERT INTO ai_model (id, tenant_id, provider, name, version, mode, location, max_classification, max_input_tokens, max_output_tokens, timeout_ms, input_price, output_price, fallback_id, proposed_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`, [id, c.who.tenantId, m.provider, m.name, m.version, PROVIDERS[m.provider].mode, m.location, m.maxClassification, m.maxInputTokens, m.maxOutputTokens, m.timeoutMs, m.inputPrice, m.outputPrice, m.fallbackId, c.who.userId]);
    await tell(c, 'model.proposed', { modelId: id, provider: m.provider, name: m.name, policyVersion: verdict.policyVersion });
    return ok(await readModel(c, id), 201);
  } },
  { spec: SPECS.approve, action: 'model.approve', handler: async c => {
    await takeTurn(c);
    // A proposal never changes, so its ID names exactly what the person saw.
    const m = await readModel(c, c.id);
    if (!m) return notFound(c, 'model.approve', c.id);
    const verdict = await judge(c, 'model.approve', { id: m.id, proposerId: m.proposedById, status: m.status });
    const { rowCount: listed } = await c.tx.query("SELECT 1 FROM ai_model WHERE status = 'approved' AND (provider, name, version) = ($1, $2, $3)", [m.provider, m.name, m.version]);
    const refused = await settle(c, 'model.approve', c.id, verdict, listed ? 'already_listed' : await fallbackProblem(c, m.fallbackId, m.location));
    if (refused) return refused;
    await c.tx.query("UPDATE ai_model SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1", [c.id, c.who.userId]);
    await tell(c, 'model.approved', { modelId: c.id, policyVersion: verdict.policyVersion });
    return ok(await readModel(c, c.id));
  } },
  { spec: SPECS.withdraw, action: 'model.withdraw', handler: async c => {
    await takeTurn(c);
    const m = await readModel(c, c.id);
    if (!m) return notFound(c, 'model.withdraw', c.id);
    const verdict = await judge(c, 'model.withdraw', { id: m.id, status: m.status }), refused = await settle(c, 'model.withdraw', c.id, verdict);
    if (refused) return refused;
    await c.tx.query("UPDATE ai_model SET status = 'withdrawn', withdrawn_by = $2, withdrawn_at = now() WHERE id = $1", [c.id, c.who.userId]);
    await tell(c, 'model.withdrawn', { modelId: c.id, was: m.status, policyVersion: verdict.policyVersion });
    return ok(await readModel(c, c.id));
  } },
  { spec: SPECS.budget, action: 'model.read', handler: async c => ok(await readBudget(c)) },
  { spec: SPECS.setBudget, action: 'budget.set', handler: async c => {
    const { monthlyMicros, requestsPerMinute, expectedVersion } = body<typeof BudgetBody>(c);
    await takeTurn(c);
    const { rows: [before] } = await c.tx.query('SELECT version, monthly_micros::float8 AS "monthlyMicros", requests_per_minute AS "requestsPerMinute" FROM model_budget');
    const verdict = await judge(c, 'budget.set'), refused = await settle(c, 'budget.set', c.who.tenantId, verdict, (before?.version ?? 0) !== expectedVersion ? 'budget_changed' : null);
    if (refused) return refused;
    await c.tx.query(`INSERT INTO model_budget (tenant_id, monthly_micros, requests_per_minute, set_by) VALUES ($1,$2,$3,$4)
      ON CONFLICT (tenant_id) DO UPDATE SET version = model_budget.version + 1, monthly_micros = $2, requests_per_minute = $3, set_by = $4, set_at = now()`, [c.who.tenantId, monthlyMicros, requestsPerMinute, c.who.userId]);
    await tell(c, 'budget.set', { version: expectedVersion + 1, monthlyMicros, requestsPerMinute, before: before ?? null, policyVersion: verdict.policyVersion });
    return ok(await readBudget(c));
  } },
  { spec: SPECS.calls, action: 'model.read', handler: async c => {
    const { before } = c.req.query as z.infer<typeof PageQuery>;
    const { rows } = await c.tx.query(`SELECT c.id, c.run_id AS "runId", c.request, c.attempt, m.provider || ' ' || m.name || ' ' || m.version AS model, m.mode, CASE WHEN c.model_id <> c.asked_model_id THEN a.provider || ' ' || a.name || ' ' || a.version END AS "fallbackFor", c.classification,
      c.status, c.reason, c.route, c.estimated_micros::float8 AS "estimatedMicros", c.actual_micros::float8 AS "actualMicros", c.usage_source AS "usageSource", c.input_tokens::float8 AS "inputTokens", c.output_tokens::float8 AS "outputTokens",
      CASE WHEN c.status <> 'refused' THEN round(extract(epoch FROM c.finished_at - c.created_at) * 1000)::int END AS milliseconds, u.name AS "startedBy", c.created_at AS "createdAt"
      FROM model_call c JOIN run r ON r.id = c.run_id JOIN app_user u ON u.id = r.created_by LEFT JOIN ai_model m ON m.id = c.model_id LEFT JOIN ai_model a ON a.id = c.asked_model_id
      WHERE $1::uuid IS NULL OR (c.created_at, c.id) < (SELECT created_at, id FROM model_call WHERE id = $1) ORDER BY c.created_at DESC, c.id DESC LIMIT ${PAGE + 1}`, [before ?? null]);
    return ok({ items: rows.slice(0, PAGE), nextCursor: rows.length > PAGE ? rows[PAGE - 1].id : null });
  } },
];

/** The text to test with, and its label. Restricted case text is never read, so it cannot be sent, saved or logged. */
async function subject(c: TaskContext, input: z.infer<typeof TestInput>): Promise<{ text: string; classification: string }> {
  if ('sample' in input) return SAMPLES[input.sample];
  const { role, stopped } = await holdAccess(c.tx, c.actorId, 'read'), verdict = permits(await activePolicy(c.tx), { role, stopped, action: 'data.read' });
  if (!verdict.allow) throw new PermanentError(verdict.reasonCode);
  for (let before: string | null = null; ;) {
    const cases = await readCases(c.tx, { before, limit: 500 }), found = cases.find(x => x.id === input.caseId);
    if (found) return { text: found.summary ?? '', classification: found.classification };
    if (cases.length < 500) throw new PermanentError('not_found');
    before = cases.at(-1)!.id;
  }
}
/** `origin` is where the providers listen. Tests pass their own. */
export const createModule = (origin?: string): PlatformModule => ({ name: 'ai-infrastructure', routes, tasks: { [TEST_TASK]: {
  // Not model.call: that belongs to the agents of the Agents module.
  action: 'model.test', input: TestInput, calls: modelCalls(origin),
  next: async c => {
    const input = TestInput.parse(c.input), about = await subject(c, input), auto = input.modelId === 'auto';
    const models: Candidate[] = auto ? await candidates(c.tx) : [];
    // Without a model that may read the text there is nothing to ask. The gateway is still asked, with no model, and records a refusal that says so.
    const first = auto ? route(models, about) : null, ask = (name: string, r: typeof first) => askModel(c, { name, action: 'model.test', modelId: auto ? r?.modelId ?? null : input.modelId, ...about, ...(r ? { route: r.why } : {}) });
    let asked = await ask('test', first);
    if ('next' in asked) return asked.next;
    // One tier up, once, when the model that was chosen gave no answer.
    const higher = first && ['failed', 'declined', 'unknown'].includes(asked.result.status) ? route(models, about, first.tier) : null;
    if (higher || (await c.tx.query("SELECT 1 FROM model_call WHERE run_id = $1 AND request = 'test_up'", [c.runId])).rowCount) { asked = await ask('test_up', higher); if ('next' in asked) return asked.next; }
    const { answer, simulated, status, reason, attempts } = asked.result;
    return { receipts: [{ kind: 'model_request', result: ModelRequestResult.parse({ simulated, status, reason, attempts, answerCharacters: answer?.length ?? null }) }] };
  },
} satisfies SteppedTask } });
export const aiInfrastructure = createModule();
