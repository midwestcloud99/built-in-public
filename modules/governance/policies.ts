// Draft, activate and restore policies (docs/adr/0003-policies.md).
import { randomUUID } from 'node:crypto';
import { ACTIONS, ROLES } from '../../packages/contracts/index.ts';
import { judge, notFound, ok, type Ctx, type ModuleRoute } from '../../packages/module-kit/index.ts';
import { activePolicy } from '../../packages/persistence/index.ts';
import { ADMIN_ONLY, FIXED_ACTIONS, isApproving, NEVER_APPROVE, policyProblems, repaired, unknownActions, usableRules } from '../../packages/security/policy.ts';
import { body, settle, tell } from './common.ts';
import { SPECS, type ActivateBody, type DraftBody, type PoliciesT, type PolicyVersionT } from './contract.ts';

type Row = Omit<PolicyVersionT, 'status' | 'allow' | 'changes' | 'problems' | 'additions' | 'removals' | 'unknownActions'> & { active: boolean; rules: unknown };
const rowsOf = async (c: Ctx, where = '', values: unknown[] = []) => (await c.tx.query(`SELECT p.id, p.version, p.active, p.rules, p.note, p.based_on AS "basedOn", p.author_id AS "authorId", a.name AS author, v.name AS approver,
  p.created_at AS "createdAt", p.activated_at AS "activatedAt" FROM policy_version p LEFT JOIN app_user a ON a.id = p.author_id LEFT JOIN app_user v ON v.id = p.approver_id ${where}
  ORDER BY p.active DESC, p.version DESC`, values)).rows as Row[];
// Drafts and earlier policies are counted apart, so many drafts cannot hide the policy someone needs to restore.
const NEWEST = 'WHERE p.active OR p.id IN (SELECT id FROM (SELECT id, row_number() OVER (PARTITION BY activated_at IS NULL ORDER BY version DESC) AS n FROM policy_version WHERE NOT active) x WHERE n <= 50)';
const allowed = (rules: unknown) => usableRules(rules)?.allow ?? null;
/** The actions a draft can set. */
const SETTABLE = ACTIONS.filter(a => !FIXED_ACTIONS.includes(a) && !ADMIN_ONLY.includes(a));
/** Settable actions the active policy does not mention, as after an old policy came back on newer code. They are only shown and offered in a draft, never given. */
async function missing(c: Ctx, rules: unknown): Promise<PoliciesT['missing']> {
  const now = allowed(rules), absent = now ? SETTABLE.filter(a => !(a in now)) : [];
  if (!absent.length) return [];
  const earlier = (await rowsOf(c, 'WHERE NOT p.active AND p.activated_at IS NOT NULL')).map(p => ({ version: p.version, allow: allowed(p.rules) }));
  return absent.map(action => {
    const last = earlier.find(p => p.allow?.[action]);
    return { action, roles: last?.allow![action]!.filter(r => !isApproving(action) || !NEVER_APPROVE.includes(r)) ?? [], from: last?.version ?? null };
  });
}
/** What each role would gain or lose. */
function changes(from: unknown, to: unknown) {
  const a = allowed(from), b = allowed(to);
  if (!a || !b) return null;
  return ACTIONS.flatMap(action => ROLES.filter(r => !!a[action]?.includes(r) !== !!b[action]?.includes(r)).map(role => ({ action, role, added: !!b[action]?.includes(role) })));
}

export const policyRoutes: ModuleRoute[] = [
  { spec: SPECS.policies, action: 'policy.read', handler: async c => {
    const active = await activePolicy(c.tx), readable = !!allowed(active?.rules);
    return ok({ actions: SETTABLE, missing: await missing(c, active?.rules), items: (await rowsOf(c, NEWEST)).map(({ active: on, rules, ...p }) => {
      const fix = readable || !p.activatedAt ? { rules, added: [], removed: [] } : repaired(rules);
      return { ...p, status: on ? 'active' : p.activatedAt ? 'earlier' : 'draft', allow: allowed(rules), changes: changes(active?.rules, rules), problems: policyProblems(fix.rules), additions: fix.added, removals: fix.removed, unknownActions: unknownActions(rules) };
    }) });
  } },
  { spec: SPECS.draft, action: 'policy.draft', handler: async c => {
    const { note, basedOn, allow, dropping = [] } = body<typeof DraftBody>(c), id = randomUUID(), active = await activePolicy(c.tx);
    // One spelling for each policy: known order, no repeats. An empty list stays, because it says that nobody was chosen. A draft cannot touch the approval safeguards.
    const rules = { allow: Object.fromEntries(ACTIONS.filter(a => allow[a] && (allow[a].length || SETTABLE.includes(a))).map(a => [a, ROLES.filter(r => allow[a]!.includes(r))])), constraints: { approverMustDifferFromProposer: true, runRequiresApprovedInitiative: true } };
    // After going back to older code, the active policy may name actions this code cannot save. Nobody takes those away without having read which.
    const lost = unknownActions(active?.rules), confirmed = lost.length === new Set(dropping).size && lost.every(a => dropping.includes(a));
    const verdict = await judge(c, 'policy.draft', { id }), changed = changes(active?.rules, rules), before = allowed(active?.rules);
    // Ending unknown rights, or saying for the first time that nobody has an action, is a change too.
    const differs = !!changed && (changed.length > 0 || lost.length > 0 || SETTABLE.some(a => a in rules.allow && !(a in before!)));
    const refused = await settle(c, 'policy.draft', id, verdict, basedOn !== active?.version ? 'policy_outdated' : !confirmed ? 'policy_drops_actions' : !differs && 'policy_unchanged');
    if (refused) return refused;
    const { rows: [{ version }] } = await c.tx.query('SELECT draft_policy($1,$2,$3,$4,$5) AS version', [id, rules, note, basedOn, c.who.userId]);
    await tell(c, 'policy.drafted', { policyId: id, version, basedOn, changes: changed, dropped: lost, policyVersion: verdict.policyVersion });
    return ok({ id, version }, 201);
  } },
  { spec: SPECS.activate, action: 'policy.activate', handler: async c => {
    const [target] = await rowsOf(c, 'WHERE p.id = $1', [c.id]), active = await activePolicy(c.tx);
    if (!target) return notFound(c, 'policy.activate', c.id);
    const { replaces } = body<typeof ActivateBody>(c), previouslyActive = !!target.activatedAt, readable = allowed(active?.rules) ? active!.version : null;
    // With no readable policy, one from an older platform version must still be a way back.
    const fix = readable === null && previouslyActive ? repaired(target.rules) : { rules: target.rules, added: [], removed: [] };
    // A policy that came with the platform has no author. Naming one keeps "unknown author" a refusal.
    const verdict = await judge(c, 'policy.activate', { id: c.id, author: target.authorId ?? (previouslyActive ? 'platform' : null), valid: !!allowed(fix.rules), fixturesPassed: !policyProblems(fix.rules).length, previouslyActive });
    const refused = await settle(c, 'policy.activate', c.id, verdict, target.active ? 'already_active' : previouslyActive && readable !== null ? 'restore_needs_draft'
      : replaces !== readable ? 'policy_changed' : !previouslyActive && target.basedOn !== readable && 'policy_outdated');
    if (refused) return refused;
    let version = target.version, policyId = c.id;
    if (fix.added.length || fix.removed.length) { // Saved rules never change, so the repaired ones become a new version.
      policyId = randomUUID();
      version = (await c.tx.query('SELECT draft_policy($1,$2,$3,$4,NULL) AS version', [policyId, fix.rules, `Policy ${target.version} restored, with the permissions this platform version needs`, target.version])).rows[0].version;
    }
    await c.tx.query('SELECT activate_policy($1,$2)', [policyId, c.who.userId]);
    await tell(c, 'policy.activated', { policyId, version, replaces: active?.version ?? null, restored: previouslyActive ? target.version : null, additions: fix.added, removals: fix.removed, changes: changes(active?.rules, fix.rules), policyVersion: verdict.policyVersion });
    return ok({ done: true });
  } },
];
