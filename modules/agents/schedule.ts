// Schedules: an agent sorts waiting work by the clock. The clock starts nothing on its own authority. Each run is started as the person who made the schedule,
// with the checks and the records of a run started by hand, and a start that is refused pauses the schedule.
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { authorize, notFound, ok, refuse, tell, type ModuleRoute, type PlatformModule, type Result } from '../../packages/module-kit/index.ts';
import { withTenant, type Tx } from '../../packages/persistence/index.ts';
import { TASKS, TOOLS } from './answers.ts';
import { SPECS, type ScheduleBody } from './contract.ts';

const read = async (tx: Tx) => ({ items: (await tx.query(`SELECT s.id, json_build_object('name', a.name, 'version', v.version) AS agent, s.agent_version_id AS "agentVersionId", s.initiative_id AS "initiativeId", s.every_minutes AS "everyMinutes", s.batch, s.enabled, s.paused_reason AS "pausedReason",
    u.name AS "createdBy", s.created_at AS "createdAt", s.next_at AS "nextAt", s.last_at AS "lastAt", s.last_started AS "lastStarted", (SELECT count(*)::int FROM schedule_run r WHERE r.schedule_id = s.id) AS started, (SELECT count(*)::int FROM (${WAITING}) w) AS waiting
  FROM schedule s JOIN agent_version v ON v.id = s.agent_version_id JOIN agent a ON a.id = v.agent_id JOIN app_user u ON u.id = s.created_by ORDER BY s.created_at`)).rows });
/** Work this version has not been run on yet: each piece once, so one that went to a person is not asked again. Only its place is read here, never its text. */
const WAITING = `SELECT c.id FROM service_case c WHERE c.category = 'unsorted' AND c.classification = 'internal'
  AND NOT EXISTS (SELECT 1 FROM run r WHERE r.task = '${TASKS.agent}' AND r.input->>'caseId' = c.id::text AND r.input->>'agentVersionId' = s.agent_version_id::text) ORDER BY c.opened_at, c.id`;
const set = (enabled: boolean): ModuleRoute['handler'] => async c => {
  const { rows: [s] } = await c.tx.query('SELECT enabled FROM schedule WHERE id = $1 FOR UPDATE', [c.id]);
  if (!s) return notFound(c, 'case.triage', c.id);
  if (s.enabled === enabled) return refuse(c, 409, 'conflict', 'not_awaiting_decision');
  await c.tx.query('UPDATE schedule SET enabled = $2, paused_reason = NULL, next_at = now() WHERE id = $1', [c.id, enabled]);
  await tell(c, enabled ? 'schedule.resumed' : 'schedule.paused', { scheduleId: c.id });
  return ok(await read(c.tx));
};

export const routes: ModuleRoute[] = [
  { spec: SPECS.schedules, action: 'run.read', handler: async c => ok(await read(c.tx)) },
  { spec: SPECS.schedule, action: 'case.triage', handler: async c => {
    const b = c.req.body as z.infer<typeof ScheduleBody>, id = randomUUID();
    const { rows: [i] } = await c.tx.query('SELECT id, created_by AS "proposerId", status FROM initiative WHERE id = $1', [b.initiativeId]);
    if (!i) return notFound(c, 'run.start', b.initiativeId);
    // Whoever may not start this run today may not have the clock start it either.
    const verdict = await authorize(c, 'run.start', i.id, i);
    if (!verdict.allow) return refuse(c, 403, 'forbidden', verdict.reasonCode);
    const { rows: [v] } = await c.tx.query("SELECT 1 FROM agent_version v JOIN agent a ON a.id = v.agent_id WHERE v.id = $1 AND v.status = 'active' AND can_own_agents(a.owner_id) AND v.spec->'tools' ? $2", [b.agentVersionId, TOOLS.read]);
    if (!v) return notFound(c, 'case.triage', b.agentVersionId);
    if ((await c.tx.query('SELECT 1 FROM schedule WHERE agent_version_id = $1', [b.agentVersionId])).rowCount) return refuse(c, 409, 'conflict', 'already_listed');
    await c.tx.query('INSERT INTO schedule (id, tenant_id, initiative_id, agent_version_id, every_minutes, batch, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, c.who.tenantId, i.id, b.agentVersionId, b.everyMinutes, b.batch, c.who.userId]);
    await tell(c, 'schedule.created', { scheduleId: id, agentVersionId: b.agentVersionId, everyMinutes: b.everyMinutes, batch: b.batch });
    return ok(await read(c.tx), 201);
  } },
  { spec: SPECS.pause, action: 'case.triage', handler: set(false) },
  { spec: SPECS.resume, action: 'case.triage', handler: set(true) },
];

/** Starts what is due. Two servers looking at once do not start the same work: the second finds the schedule locked and leaves it. */
export const tick: NonNullable<PlatformModule['tick']> = async ({ pool, start }) => {
  for (const due of (await pool.query('SELECT id, tenant_id FROM due_schedules()')).rows) await withTenant(pool, due.tenant_id, async tx => {
    const { rows: [s] } = await tx.query('SELECT s.id, s.initiative_id, s.agent_version_id, s.batch, s.created_by FROM schedule s WHERE s.id = $1 AND s.enabled AND s.next_at <= now() FOR UPDATE SKIP LOCKED', [due.id]);
    if (!s) return;
    const { rows: cases } = await tx.query(`SELECT w.id FROM schedule s, LATERAL (${WAITING} LIMIT s.batch) w WHERE s.id = $1`, [s.id]);
    let started = 0, refused: Result | undefined;
    for (const { id } of cases) {
      const r = await start(tx, { tenantId: due.tenant_id, userId: s.created_by }, { initiativeId: s.initiative_id, task: TASKS.agent, input: { caseId: id, agentVersionId: s.agent_version_id } });
      if (r.status !== 202) { refused = r; break; }
      await tx.query('INSERT INTO schedule_run (schedule_id, run_id, tenant_id) VALUES ($1,$2,$3)', [s.id, (r.body as { id: string }).id, due.tenant_id]); started++;
    }
    const reason = refused ? (refused.body as { error: { reason: string } }).error.reason : null;
    await tx.query("UPDATE schedule SET last_at = now(), last_started = $2, next_at = now() + make_interval(mins => every_minutes), enabled = $3::text IS NULL, paused_reason = $3 WHERE id = $1", [s.id, started, reason]);
  });
};
