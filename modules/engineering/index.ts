// Engineering: contract comparison, release records and what undoing a release would take.
// Nothing here deploys, runs a command, or calls git, a build service or the network. Records are all it keeps.
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { z } from 'zod';
import type { Action, ErrorT } from '../../packages/contracts/index.ts';
import { body, judge, notFound, ok, recorded, refuse, tell, type Ctx, type ModuleRoute, type PlatformModule, type Result } from '../../packages/module-kit/index.ts';
import { activePolicy } from '../../packages/persistence/index.ts';
import { policyProblems, repaired, type PolicyResult } from '../../packages/security/policy.ts';
import { compareContracts, type Comparison } from './compare.ts';
import { SPECS, type ApproveBody, type CompareQuery, type ContractT, type EvidenceBody, type EvidenceT, type FindingsT, type ProposeBody, type ReleaseDetailT } from './contract.ts';

const MAX_OPEN = 5, MAX_EVIDENCE = 30, SHOWN = 500, NEEDED = ['tests', 'typecheck', 'build'];
const hashOf = (s: string) => createHash('sha256').update(s).digest('hex');
/** One change to releases at a time in an organization, so evidence cannot arrive while someone approves. */
const takeTurn = (c: Ctx) => c.tx.query("SELECT pg_advisory_xact_lock(hashtextextended('releases:' || $1, 7406))", [c.who.tenantId]);
const MESSAGES: Record<string, string> = {
  not_awaiting_decision: 'This release has already been decided.',
  not_author: 'Only its author or a reviewer can do this.',
  checks_not_passed: 'The latest tests, typecheck and build must all be reported as passed.',
  breaking_not_stated: 'This contract breaks callers, or might. The author must say what callers have to do.',
  breaking_not_accepted: 'This contract breaks callers, or might. Accept that explicitly, or turn the release down.',
  evidence_changed: 'Evidence was added while you were looking. Read it again.',
  release_changed: 'Something about this release changed while you were looking. Read it again.',
  contract_changed: 'This server now serves another contract than the one you saw. Check it again.',
  baseline_replaced: 'Another release was approved after this one was proposed. Propose it again, so that it is compared with that one.',
  commit_listed: 'This commit already has an open or approved release.',
  too_many_candidates: `You already have ${MAX_OPEN} open candidates. Someone must decide on those first, or you can take one back.`,
  too_much_evidence: `You have reported ${MAX_EVIDENCE} results for this release, which is the most one person can.`,
};
/** Records the final answer once, and returns the refusal or null. `conflict` is a reason of this module, used only if the permission rules allow. */
async function settle(c: Ctx, action: Action, resourceId: string | null, verdict: PolicyResult, conflict: string | null = null): Promise<Result | null> {
  const final = verdict.allow && conflict ? { ...verdict, allow: false, reasonCode: conflict } : verdict, reason = final.reasonCode;
  await recorded(c, action, resourceId, final);
  if (final.allow) return null;
  if (!MESSAGES[reason]) return refuse(c, 403, 'forbidden', reason);
  const status = reason === 'not_author' ? 403 : 409;
  return { status, body: { error: { code: status === 403 ? 'forbidden' : 'conflict', reason, message: MESSAGES[reason], correlationId: c.correlationId } } satisfies ErrorT };
}

type Kept = ContractT & { document: string };
/** Written as `npm run openapi` writes the file, so the hash is that of packages/contracts/openapi.json at the same commit. */
const written = (doc: unknown) => JSON.stringify(doc, null, 2) + '\n';
const keep = (document: string, source: ContractT['source'], commit: string | null): Kept => ({ hash: hashOf(document), version: String(JSON.parse(document).info?.version), source, commit, document });
/** The contract as it was before this module existed, version 1.6.0. It is a file here and belongs to no release, so it names no commit. */
const PINNED = keep(readFileSync(new URL('./pinned/contract-1.6.0.json', import.meta.url), 'utf8'), 'pinned', null);
const served = new WeakMap<object, Promise<Kept>>();
/** What this very server answers for its contract. The request stays inside this process. */
function running(c: Ctx): Promise<Kept> {
  const app = c.req.server;
  if (!served.has(app)) {
    const read = app.inject({ url: '/api/v1/openapi.json' }).then(r => { if (r.statusCode !== 200) throw Error('The contract could not be read'); return keep(written(r.json()), 'running', null); });
    served.set(app, read); read.catch(() => served.delete(app)); // The next request tries again.
  }
  return served.get(app)!;
}
/** Finished comparisons. Two hashes stand for two texts that never change, so the answer does not change either. One that ran out of time is not kept, because the next try may finish. */
const compared = new Map<string, Comparison>();
function compareAll(from: Kept, to: Kept): Comparison {
  const key = `${from.hash} ${to.hash}`, r = compared.get(key) ?? compareContracts(JSON.parse(from.document), JSON.parse(to.document));
  // The one used last goes to the end, and the one at the front goes first.
  compared.delete(key); if (r.stopped !== 'ms') compared.set(key, r);
  if (compared.size > 20) compared.delete(compared.keys().next().value!);
  return r;
}
const compare = (from: Kept, to: Kept): FindingsT => { const { stopped: _, ...r } = compareAll(from, to); return { ...r, findings: r.findings.slice(0, SHOWN) }; };
const readContract = async (c: Ctx, hash: string): Promise<Kept | undefined> => (await c.tx.query(`SELECT k.hash, k.version, 'release' AS source, (SELECT r.commit_sha FROM release r WHERE r.contract_hash = k.hash ORDER BY r.seq DESC LIMIT 1) AS commit, k.document FROM api_contract k WHERE k.hash = $1`, [hash])).rows[0];
const shown = ({ document: _, ...k }: Kept): ContractT => k;

const RELEASE = `SELECT r.id, r.commit_sha AS commit, r.summary, k.version AS "contractVersion", r.contract_hash AS "contractHash", r.status, a.name AS author, r.author_id AS "authorId", r.created_at AS "createdAt", d.name AS "decidedBy", r.decided_at AS "decidedAt",
  r.migrations, r.baseline_id AS "baselineId", r.comparison, r.breaking_statement AS "breakingStatement", r.seen AS "approvedSeen", r.seen_evidence AS "approvedEvidence", r.accepted_breaking AS "acceptedBreaking"
  FROM release r JOIN api_contract k ON k.hash = r.contract_hash JOIN app_user a ON a.id = r.author_id LEFT JOIN app_user d ON d.id = r.decided_by`;
type Migration = { name: string; checksum: string };
type Row = Omit<ReleaseDetailT, 'evidence' | 'rollback' | 'contributorIds' | 'seen' | 'createdAt' | 'decidedAt'> & { createdAt: Date; decidedAt: Date | null; migrations: Migration[] };
const readMigrations = async (c: Ctx): Promise<Migration[]> => (await c.tx.query('SELECT name, checksum FROM applied_migrations()')).rows;
const readRelease = async (c: Ctx, id: string): Promise<Row | undefined> => (await c.tx.query(`${RELEASE} WHERE r.id = $1`, [id])).rows[0];
/** By number, not by time: the clock can step back. */
const latestApproved = async (c: Ctx): Promise<Row | undefined> => (await c.tx.query(`${RELEASE} WHERE r.status = 'approved' ORDER BY r.decision_seq DESC LIMIT 1`)).rows[0];
const readEvidence = async (c: Ctx, id: string): Promise<(EvidenceT & { reporterId: string | null })[]> => (await c.tx.query(`SELECT e.id, e.kind, u.name AS "reportedBy", e.reported_by AS "reporterId", e.outcome, e.passed, e.failed, e.skipped, e.command, e.note, e.created_at AS "createdAt",
  e.kind = 'other' OR e.seq = max(e.seq) OVER (PARTITION BY e.kind) AS current FROM release_evidence e LEFT JOIN app_user u ON u.id = e.reported_by WHERE e.release_id = $1 ORDER BY e.seq`, [id])).rows;

/** The actions a version of the code knows, read from its contract. Null if they are not where this platform puts them. */
function actionsOf(document: string): string[] | null {
  const path = ['paths', '/api/v1/session', 'get', 'responses', '200', 'content', 'application/json', 'schema', 'properties', 'allowedActions', 'items', 'enum'];
  const list = path.reduce<unknown>((o, k) => o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined, JSON.parse(document));
  return Array.isArray(list) && list.every(a => typeof a === 'string') ? list : null;
}
/** Since 1.8.0 the code ignores policy actions it does not know (usableRules in packages/security/policy.ts). */
const ignoresUnknown = (version: string) => { const [major, minor] = version.split('.').map(Number); return major! > 1 || (major === 1 && minor! >= 8); };
async function rollback(c: Ctx, r: Row): Promise<ReleaseDetailT['rollback']> {
  const target = r.baselineId ? await readRelease(c, r.baselineId) : undefined;
  if (!target) return { target: null, databaseChanges: [], appliedSinceProposed: [], unknownActions: null, ignoresUnknownActions: null, restorablePolicy: null, callersBroken: null, callersNotChecked: null };
  const [now, before] = [(await readContract(c, r.contractHash))!, (await readContract(c, target.contractHash))!], back = compareAll(now, before), known = actionsOf(before.document);
  const named = (rules: unknown) => { const allow = (rules as { allow?: unknown } | null)?.allow; return allow && typeof allow === 'object' ? Object.keys(allow) : null; }, active = named((await activePolicy(c.tx))?.rules);
  const { rows: earlier } = await c.tx.query('SELECT version, rules FROM policy_version WHERE NOT active AND activated_at IS NOT NULL ORDER BY version DESC');
  // Read now, not from the record: going back would run on this database as it is.
  const applied = await readMigrations(c), without = (list: Migration[]) => applied.filter(m => !list.some(t => t.name === m.name && t.checksum === m.checksum)).map(m => m.name);
  // With no policy it can read, the older code adds what it needs to the one that is restored. repaired() was the same then.
  const usable = (rules: unknown) => { const fixed = repaired(rules).rules; return !policyProblems(fixed).length && !!named(fixed)?.every(a => known!.includes(a)); };
  return {
    target: { id: target.id, commit: target.commit, contractVersion: target.contractVersion, contractHash: target.contractHash, approvedAt: target.decidedAt!.toISOString() },
    databaseChanges: without(target.migrations), appliedSinceProposed: without(r.migrations),
    unknownActions: known && active ? active.filter(a => !known.includes(a)) : null, ignoresUnknownActions: ignoresUnknown(target.contractVersion),
    restorablePolicy: known && (earlier.find(p => usable(p.rules))?.version ?? null), // A comparison that was cut short would understate it.
    callersBroken: back.stopped ? null : back.breaking, callersNotChecked: back.stopped ? null : back.notChecked,
  };
}
/** Everything an approver has to read, and one hash that stands for all of it. */
async function detail(c: Ctx, r: Row) {
  const all = await readEvidence(c, r.id), evidence = all.map(({ reporterId: _, ...e }) => e), undo = await rollback(c, r);
  const contributorIds = [...new Set([r.authorId, ...all.flatMap(e => e.reporterId ?? [])])];
  const { status: _s, decidedBy: _d, decidedAt: _t, approvedEvidence: _e, acceptedBreaking: _a, ...content } = r;
  // What going back breaks follows from the two contracts, which are in the hash. Whether it could be worked out in time must not make a reading out of date.
  const { callersBroken: _b, callersNotChecked: _n, ...fixed } = undo;
  return { ...r, evidence, rollback: undo, contributorIds, seen: hashOf(JSON.stringify([content, evidence, fixed])) };
}

const routes: ModuleRoute[] = [
  { spec: SPECS.contracts, action: 'release.read', handler: async c => {
    const { rows } = await c.tx.query(`SELECT * FROM (SELECT DISTINCT ON (r.contract_hash) r.contract_hash AS hash, k.version, 'release' AS source, r.commit_sha AS commit, r.seq FROM release r JOIN api_contract k ON k.hash = r.contract_hash
      ORDER BY r.contract_hash, r.seq DESC) x ORDER BY seq DESC LIMIT 50`);
    const now = shown(await running(c));
    return ok({ items: [now, ...[...rows, shown(PINNED)].filter((k, i, all) => k.hash !== now.hash && all.findIndex(x => x.hash === k.hash) === i)] });
  } },
  { spec: SPECS.comparison, action: 'release.read', handler: async c => {
    const q = c.req.query as z.infer<typeof CompareQuery>, now = await running(c);
    const find = async (hash: string) => hash === now.hash ? now : await readContract(c, hash) ?? (hash === PINNED.hash ? PINNED : undefined);
    const from = await find(q.from ?? PINNED.hash), to = await find(q.to ?? now.hash);
    if (!from || !to) { await recorded(c, 'release.read', null, { allow: false, reasonCode: 'not_found', policyVersion: null }); return refuse(c, 404, 'not_found', 'not_found'); }
    return ok({ from: shown(from), to: shown(to), ...compare(from, to) });
  } },
  // Every open candidate, because each person can have only a few. The others are limited by kind, so many of one cannot hide the other.
  { spec: SPECS.releases, action: 'release.read', handler: async c => ok({ items: (await c.tx.query(`${RELEASE} WHERE r.status = 'proposed' OR r.id IN (SELECT id FROM (SELECT id, row_number() OVER (PARTITION BY status ORDER BY decision_seq DESC) AS n FROM release WHERE status <> 'proposed') x WHERE n <= 50)
    ORDER BY array_position(ARRAY['proposed','approved','turned_down'], r.status), coalesce(r.decision_seq, r.seq) DESC`)).rows }) },
  { spec: SPECS.release, action: 'release.read', handler: async c => { const r = await readRelease(c, c.id); return r ? ok(await detail(c, r)) : notFound(c, 'release.read', c.id); } },
  { spec: SPECS.propose, action: 'release.propose', handler: async c => {
    const b = body<typeof ProposeBody>(c), id = randomUUID(), now = await running(c);
    await takeTurn(c);
    const verdict = await judge(c, 'release.propose'), baseline = await latestApproved(c), before = baseline && await readContract(c, baseline.contractHash), comparison = before ? compare(before, now) : null;
    const { rows: [n] } = await c.tx.query("SELECT count(*) FILTER (WHERE status = 'proposed' AND author_id = $1)::int AS open, count(*) FILTER (WHERE status <> 'turned_down' AND commit_sha = $2)::int AS same FROM release", [c.who.userId, b.commit]);
    const refused = await settle(c, 'release.propose', id, verdict, b.contractHash !== now.hash ? 'contract_changed' : n.same ? 'commit_listed' : n.open >= MAX_OPEN ? 'too_many_candidates' : comparison && comparison.breaking + comparison.notChecked > 0 && !b.breakingStatement ? 'breaking_not_stated' : null);
    if (refused) return refused;
    const migrations = await readMigrations(c);
    await c.tx.query('INSERT INTO api_contract (tenant_id, hash, version, document) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [c.who.tenantId, now.hash, now.version, now.document]);
    await c.tx.query('INSERT INTO release (id, tenant_id, commit_sha, summary, contract_hash, migrations, baseline_id, comparison, breaking_statement, author_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [id, c.who.tenantId, b.commit, b.summary, now.hash, JSON.stringify(migrations), baseline?.id ?? null, comparison && JSON.stringify(comparison), b.breakingStatement, c.who.userId]);
    // The database adds what this platform can see for itself (migration 023). Everything else about a release is what a person says.
    await tell(c, 'release.proposed', { releaseId: id, commit: b.commit, contractHash: now.hash, baselineId: baseline?.id ?? null, breaking: comparison?.breaking ?? null, notChecked: comparison?.notChecked ?? null, policyVersion: verdict.policyVersion });
    return ok(await readRelease(c, id), 201);
  } },
  { spec: SPECS.report, action: 'release.report', handler: async c => {
    const b = body<typeof EvidenceBody>(c), evidenceId = randomUUID();
    await takeTurn(c);
    const r = await readRelease(c, c.id);
    if (!r) return notFound(c, 'release.report', c.id);
    const verdict = await judge(c, 'release.report', { id: r.id, status: r.status });
    const { rows: [n] } = await c.tx.query('SELECT count(*)::int AS mine FROM release_evidence WHERE release_id = $1 AND reported_by = $2', [c.id, c.who.userId]);
    const refused = await settle(c, 'release.report', c.id, verdict, n.mine >= MAX_EVIDENCE ? 'too_much_evidence' : null);
    if (refused) return refused;
    await c.tx.query('INSERT INTO release_evidence (id, tenant_id, release_id, kind, reported_by, outcome, passed, failed, skipped, command, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [evidenceId, c.who.tenantId, c.id, b.kind, c.who.userId, b.outcome, b.counts?.passed ?? null, b.counts?.failed ?? null, b.counts?.skipped ?? null, b.command, b.note]);
    // The command and the note are typed by a person, so they stay out of the event.
    await tell(c, 'release.evidence_reported', { releaseId: c.id, evidenceId, kind: b.kind, outcome: b.outcome, policyVersion: verdict.policyVersion });
    return ok(await readRelease(c, c.id), 201);
  } },
  { spec: SPECS.approve, action: 'release.approve', handler: async c => {
    const b = body<typeof ApproveBody>(c);
    await takeTurn(c);
    const r = await readRelease(c, c.id);
    if (!r) return notFound(c, 'release.approve', c.id);
    const d = await detail(c, r), incompatible = !!d.comparison && d.comparison.breaking + d.comparison.notChecked > 0, ids = d.evidence.map(e => e.id);
    const verdict = await judge(c, 'release.approve', { id: d.id, status: d.status, author: d.authorId, contributors: d.contributorIds, incompatible, stated: d.breakingStatement !== null, accepted: b.acceptBreaking,
      checksPassed: NEEDED.every(kind => d.evidence.some(e => e.kind === kind && e.current && e.outcome === 'passed')) });
    const refused = await settle(c, 'release.approve', c.id, verdict, ((await latestApproved(c))?.id ?? null) !== d.baselineId ? 'baseline_replaced'
      : ids.length !== b.evidenceIds.length || ids.some(id => !b.evidenceIds.includes(id)) ? 'evidence_changed' : d.seen !== b.seen ? 'release_changed' : null);
    if (refused) return refused;
    await c.tx.query("UPDATE release SET status = 'approved', decided_by = $2, decided_at = clock_timestamp(), seen = $3, seen_evidence = $4, accepted_breaking = $5 WHERE id = $1", [c.id, c.who.userId, d.seen, ids, incompatible && b.acceptBreaking]);
    await tell(c, 'release.approved', { releaseId: c.id, commit: d.commit, contractHash: d.contractHash, seen: d.seen, evidenceIds: ids, acceptedBreaking: incompatible && b.acceptBreaking, rollback: d.rollback, policyVersion: verdict.policyVersion });
    return ok(await readRelease(c, c.id));
  } },
  { spec: SPECS.turnDown, action: 'release.turn_down', handler: async c => {
    await takeTurn(c);
    const r = await readRelease(c, c.id);
    if (!r) return notFound(c, 'release.turn_down', c.id);
    const verdict = await judge(c, 'release.turn_down', { id: r.id, status: r.status, author: r.authorId }), refused = await settle(c, 'release.turn_down', c.id, verdict);
    if (refused) return refused;
    await c.tx.query("UPDATE release SET status = 'turned_down', decided_by = $2, decided_at = clock_timestamp() WHERE id = $1", [c.id, c.who.userId]);
    await tell(c, 'release.turned_down', { releaseId: c.id, policyVersion: verdict.policyVersion });
    return ok(await readRelease(c, c.id));
  } },
];
export const engineering: PlatformModule = { name: 'engineering', routes };
