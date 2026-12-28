// The queue of changes waiting for a person, and deciding one (docs/adr/0007-approvals.md). The worker asks and makes the change.
import { event, judge, notFound, ok, type ModuleRoute } from '../../packages/module-kit/index.ts';
import { fingerprint } from '../../packages/module-kit/changes.ts';
import { activePolicy } from '../../packages/persistence/index.ts';
import { permits } from '../../packages/security/policy.ts';
import { missingModels } from '../ai-infrastructure/usage.ts';
import { body, settle } from './common.ts';
import { SPECS, type ApprovalT, type DecideBody } from './contract.ts';

/** Each requester's turn comes round, so many requests from one person never hide another's. `mine` ignores that. */
const ROWS = `SELECT p.id, p.run_id AS "runId", i.title AS "initiativeTitle", p.action, p.record_id AS "recordId", p.revision, p.payload, p.payload_hash AS "payloadHash", p.source, p.source_hidden AS "sourceHidden", CASE WHEN p.change_name IS NOT NULL THEN json_build_object('name', p.change_name, 'title', p.change_title) END AS change, p.policy_version AS "policyVersion",
  CASE WHEN v.id IS NOT NULL THEN json_build_object('name', g.name, 'version', v.version, 'authorId', v.author_id, 'ownerId', g.owner_id) END AS agent, v.id AS "versionId", v.spec->'models' AS models,
  p.requested_by AS "requestedById", u.name AS "requestedBy", p.requested_at AS "requestedAt", p.expires_at AS "expiresAt", p.state AS status, p.void_reason AS "voidReason", d.name AS approver, p.reason, p.decided_at AS "decidedAt"
  FROM (SELECT *, row_number() OVER (PARTITION BY open, requested_by ORDER BY CASE WHEN open THEN requested_at END, requested_at DESC, id) AS turn
    FROM (SELECT *, state = 'waiting' AS open FROM (SELECT *, CASE WHEN status IN ('waiting','approved') AND expires_at <= clock_timestamp() THEN 'expired' ELSE status END AS state FROM approval) s) o) p
  JOIN run r ON r.id = p.run_id JOIN initiative i ON i.id = r.initiative_id JOIN app_user u ON u.id = p.requested_by
  LEFT JOIN app_user d ON d.id = p.approver_id LEFT JOIN agent_version v ON v.id = p.agent_version_id LEFT JOIN agent g ON g.id = v.agent_id`;
const PER_PERSON = 5, SHOWN = 50;

export const approvalRoutes: ModuleRoute[] = [
  { spec: SPECS.approvals, action: 'approval.read', handler: async c => {
    // Requests can quote a record, so beyond their own, people see them only if they decide or audit.
    const policy = await activePolicy(c.tx), sees = (['approval.decide', 'decision.read'] as const).some(action => permits(policy, { role: c.access.role, stopped: false, action }).allow);
    const known = new Map<string, string[]>(); // Many requests can come from one agent version.
    const all = async (where: string, order: string, limit: number) => {
      const { rows } = await c.tx.query(`${ROWS} WHERE ${where} ORDER BY ${order} LIMIT ${limit}`, where.includes('$1') ? [c.who.userId] : []), shown: ApprovalT[] = [];
      for (const { versionId, models, ...a } of rows as (ApprovalT & { versionId: string | null; models: string[] | null })[]) {
        const usable = a.status === 'waiting' || a.status === 'approved';
        if (usable && versionId && !known.has(versionId)) known.set(versionId, await missingModels(c.tx, models ?? [], versionId));
        const gone = usable && versionId ? known.get(versionId)! : [];
        shown.push(gone.length ? { ...a, missingModels: gone } : a);
      }
      return shown;
    };
    const mine = await all('p.requested_by = $1', 'p.open DESC, p.requested_at DESC, p.id', 20);
    if (!sees) return ok({ waiting: null, more: [], mine, settled: null });
    const waiting = await all(`p.open AND p.turn <= ${PER_PERSON}`, 'p.turn, p.requested_at, p.id', SHOWN);
    const { rows: totals } = await c.tx.query(`SELECT u.name, p.requested_by AS id, count(*)::int AS n FROM approval p JOIN app_user u ON u.id = p.requested_by WHERE p.status = 'waiting' AND p.expires_at > clock_timestamp() GROUP BY 1, 2 ORDER BY 1, 2`);
    const more = totals.map(t => ({ requestedBy: t.name, count: t.n - waiting.filter(w => w.requestedById === t.id).length })).filter(m => m.count > 0);
    return ok({ waiting, more, mine, settled: await all(`NOT p.open AND p.turn <= ${PER_PERSON}`, 'coalesce(p.decided_at, p.requested_at) DESC, p.id', SHOWN) });
  } },
  { spec: SPECS.decide, action: 'approval.decide', handler: async c => {
    const { approve, reason, payloadHash: seen } = body<typeof DecideBody>(c);
    // Whoever comes second, or finds the worker using or ending it, waits here and then sees the result.
    await c.tx.query('SELECT lock_approval($1)', [c.id]);
    // One already marked as expired stays so, even if the computer's clock steps back.
    const { rows: [a] } = await c.tx.query(`SELECT p.status, p.change_name, p.payload, p.requested_by, p.run_id, p.action, extract(epoch FROM p.expires_at)::float8 AS expires, extract(epoch FROM greatest(clock_timestamp(), CASE WHEN p.status = 'expired' THEN p.expires_at END))::float8 AS now, r.initiative_id, r.trace_id,
      v.id IS NOT NULL AS by_agent, v.author_id, g.owner_id FROM approval p JOIN run r ON r.id = p.run_id LEFT JOIN agent_version v ON v.id = p.agent_version_id LEFT JOIN agent g ON g.id = v.agent_id WHERE p.id = $1`, [c.id]);
    if (!a) return notFound(c, 'approval.decide', c.id);
    const verdict = await judge(c, 'approval.decide', { id: c.id, requestedBy: a.requested_by, authors: a.by_agent ? [a.author_id, a.owner_id] : [], expiresAt: a.expires, now: a.now, decided: a.status !== 'waiting', reason });
    const same = seen === fingerprint(a.change_name, a.payload);
    // The database checks the time and the people once more; false here means it ended in this very moment.
    const done = verdict.allow && same && (await c.tx.query('SELECT decide_approval($1,$2,$3,$4) AS done', [c.id, c.who.userId, approve, reason])).rows[0].done;
    const refused = await settle(c, 'approval.decide', c.id, verdict, !same ? 'approval_mismatch' : !done && 'approval_expired');
    if (refused) return refused;
    await event(c, approve ? 'approval.approved' : 'approval.rejected', a.initiative_id, a.run_id, a.trace_id, { approvalId: c.id, action: a.action, change: a.change_name, payloadHash: seen, policyVersion: verdict.policyVersion });
    return ok({ done: true });
  } },
];
