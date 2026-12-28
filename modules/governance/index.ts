// Administration & Governance: people and the stop switch. Policies are in policies.ts, agents in agents.ts, approvals in approvals.ts. Rules are in packages/security/policy.ts; writes go through the narrow database functions.
import { randomUUID } from 'node:crypto';
import { judge, notFound, ok, type Ctx, type ModuleRoute, type PlatformModule } from '../../packages/module-kit/index.ts';
import { body, settle, tell } from './common.ts';
import { INVITATION_HOURS, SPECS, type InviteBody, type RoleBody, type StopBody } from './contract.ts';
import { agentRoutes } from './agents.ts';
import { approvalRoutes } from './approvals.ts';
import { policyRoutes } from './policies.ts';

const PEOPLE = `SELECT u.id, u.name, u.email, m.role, m.status, u.retired_at IS NOT NULL AS retired,
  (SELECT i.expires_at FROM invitation i WHERE i.user_id = u.id AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()) AS "invitedUntil"
  FROM membership m JOIN app_user u ON u.id = m.user_id ORDER BY u.retired_at IS NOT NULL, u.name, u.id`;
const member = async (c: Ctx) => (await c.tx.query('SELECT role, status FROM membership WHERE user_id = $1', [c.id])).rows[0] as { role: string; status: string } | undefined;
/** Returns 'last_admin' if the change would leave no active admin, and changes nothing. */
async function setMembership(c: Ctx, role: string | null, suspend: boolean): Promise<'last_admin' | false> {
  const { rows: [{ result }] } = await c.tx.query('SELECT set_membership($1,$2,$3) AS result', [c.id, role, suspend]);
  if (result === 'ok') return false;
  if (result === 'last_admin') return result;
  throw Error(`An allowed membership change returned ${result}`);
}

const routes: ModuleRoute[] = [
  { spec: SPECS.access, action: 'membership.read', handler: async c => {
    const { rows: [stop] } = await c.tx.query('SELECT s.stopped, s.stopped_by AS "byId", u.name AS by, s.reason, s.changed_at AS "changedAt" FROM platform_state s LEFT JOIN app_user u ON u.id = s.stopped_by');
    return ok({ people: (await c.tx.query(PEOPLE)).rows, stop });
  } },
  { spec: SPECS.invite, action: 'membership.invite', handler: async c => {
    const { email, name, role, tokenHash } = body<typeof InviteBody>(c), id = randomUUID();
    const verdict = await judge(c, 'membership.invite', { id, targetRole: role });
    if (!verdict.allow) return (await settle(c, 'membership.invite', id, verdict))!;
    // Recorded, so a return is not mistaken for a stranger with the same address.
    const { rows: [former] } = await c.tx.query("SELECT u.id FROM app_user u JOIN membership m ON m.user_id = u.id WHERE u.email = lower($1) AND u.retired_at IS NULL AND m.status = 'suspended'", [email]);
    await c.tx.query('SAVEPOINT invite');
    const person: string | null | undefined = await c.tx.query('SELECT invite_member($1,$2,$3,$4,$5,$6,$7) AS person', [id, email, name, role, tokenHash, INVITATION_HOURS, c.who.userId]).then(r => r.rows[0].person, async (e: { code?: string }) => {
      if (e.code !== '23505') throw e;
      await c.tx.query('ROLLBACK TO SAVEPOINT invite'); // Undefined means the link's hash is already stored.
    });
    const refused = await settle(c, 'membership.invite', id, verdict, person === undefined ? 'link_already_used' : person === null && 'cannot_invite');
    if (refused) return refused;
    await tell(c, 'membership.invited', { personId: person, invitationId: id, role, replacesPersonId: former?.id ?? null, policyVersion: verdict.policyVersion });
    return ok({ personId: person, expiresAt: (await c.tx.query('SELECT expires_at FROM invitation WHERE id = $1', [id])).rows[0].expires_at }, 201);
  } },
  { spec: SPECS.role, action: 'membership.change', handler: async c => {
    const { role } = body<typeof RoleBody>(c), before = await member(c);
    if (!before) return notFound(c, 'membership.change', c.id);
    const verdict = await judge(c, 'membership.change', { id: c.id, targetRole: role });
    const refused = await settle(c, 'membership.change', c.id, verdict, before.status === 'suspended' ? 'access_ended' : before.role === role ? 'same_role' : verdict.allow && await setMembership(c, role, false));
    if (refused) return refused;
    await tell(c, 'membership.role_changed', { personId: c.id, from: before.role, to: role, policyVersion: verdict.policyVersion });
    return ok({ done: true });
  } },
  { spec: SPECS.suspend, action: 'membership.suspend', handler: async c => {
    const before = await member(c);
    if (!before) return notFound(c, 'membership.suspend', c.id);
    const verdict = await judge(c, 'membership.suspend', { id: c.id });
    const refused = await settle(c, 'membership.suspend', c.id, verdict, before.status === 'suspended' ? 'access_ended' : verdict.allow && await setMembership(c, null, true));
    if (refused) return refused;
    await tell(c, 'membership.suspended', { personId: c.id, from: before.status, policyVersion: verdict.policyVersion });
    return ok({ done: true });
  } },
  { spec: SPECS.stop, action: 'platform.stop', handler: async c => {
    // Stopping twice would put the second person's name on the stop, and the first could then resume their own.
    const { reason } = body<typeof StopBody>(c), verdict = await judge(c, 'platform.stop', { id: c.who.tenantId });
    const refused = await settle(c, 'platform.stop', c.who.tenantId, verdict, c.access.stopped && 'already_stopped');
    if (refused) return refused;
    await c.tx.query('SELECT set_stopped(true,$1,$2)', [c.who.userId, reason]);
    await tell(c, 'platform.stopped', { reason, policyVersion: verdict.policyVersion });
    return ok({ done: true });
  } },
  { spec: SPECS.resume, action: 'platform.resume', handler: async c => {
    const verdict = await judge(c, 'platform.resume', { id: c.who.tenantId, stoppedBy: c.access.stoppedBy }), refused = await settle(c, 'platform.resume', c.who.tenantId, verdict);
    if (refused) return refused;
    await c.tx.query('SELECT set_stopped(false,NULL,NULL)');
    await tell(c, 'platform.resumed', { stoppedBy: c.access.stoppedBy, policyVersion: verdict.policyVersion });
    return ok({ done: true });
  } },
  ...policyRoutes, ...agentRoutes, ...approvalRoutes,
];
export const governance: PlatformModule = { name: 'governance', routes };
