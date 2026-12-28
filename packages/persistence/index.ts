import { readdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { EVENT_SCHEMA_VERSION, type EventT, type Role } from '../contracts/index.ts';
import type { ActivePolicy } from '../security/policy.ts';
import { sha256 } from '../security/credentials.ts';

export type Tx = pg.PoolClient;
export function createPool(connectionString: string) {
  const pool = new pg.Pool({ connectionString, max: 10 });
  // Idle connections drop when the database restarts; the next query reconnects.
  pool.on('error', () => {});
  return pool;
}

/** Work that hangs loses its connection and its locks after this long, so it cannot hold up a stop. */
const TRANSACTION_MS = '20000';
/** Every tenant read and write goes through here. The tenant setting lasts for one transaction only. */
export async function withTenant<T>(pool: pg.Pool, tenantId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
  const tx = await pool.connect();
  let broken: Error | undefined;
  // A connection cut while in use reports here as well as on the next query. Unhandled, it would end the process.
  const lost = (e: Error) => { broken = e; };
  tx.on('error', lost);
  try {
    await tx.query('BEGIN');
    await tx.query("SELECT set_config('app.tenant_id', $1, true), set_config('transaction_timeout', $2, true)", [tenantId, TRANSACTION_MS]);
    const result = await work(tx);
    // PostgreSQL answers ROLLBACK here if an earlier error was caught and ignored. Never report that as saved.
    if ((await tx.query('COMMIT')).command !== 'COMMIT') throw Error('The transaction was rolled back');
    return result;
  } catch (error) {
    await tx.query('ROLLBACK').catch((e: Error) => { broken = e; });
    throw error;
  } finally { tx.off('error', lost); tx.release(broken); }
}

export type Access = { role: Role | null; stopped: boolean | null; stoppedBy: string | null };
/** Raised when an organization's lock was not free within 2 seconds: a stop or a change to people is waiting or being saved. */
export const isBusy = (e: unknown) => (e as { code?: string }).code === 'PB001';
/** The person's role now (null unless active) and the stop switch. 'act' keeps both true until this transaction ends. */
export async function holdAccess(tx: Tx, userId: string, mode: 'read' | 'act' | 'change'): Promise<Access> {
  return (await tx.query('SELECT role, stopped, stopped_by AS "stoppedBy" FROM hold_access($1,$2)', [userId, mode])).rows[0];
}

export async function activePolicy(tx: Tx): Promise<ActivePolicy> {
  const { rows } = await tx.query('SELECT version, rules FROM policy_version WHERE active');
  return rows[0] ?? null;
}

export async function recordDecision(tx: Tx, d: { tenantId: string; actorId: string; action: string; resourceId: string | null; allow: boolean; review?: boolean; reasonCode: string; policyVersion: number | null; correlationId: string }) {
  await tx.query('INSERT INTO policy_decision (id,tenant_id,actor_id,action,resource_id,outcome,reason_code,policy_version,correlation_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [randomUUID(), d.tenantId, d.actorId, d.action, d.resourceId, d.allow ? 'allow' : d.review ? 'review' : 'deny', d.reasonCode, d.policyVersion, d.correlationId]);
}

type NewEvent = Pick<EventT, 'type' | 'tenantId' | 'initiativeId' | 'runId' | 'actorId' | 'actorType' | 'correlationId' | 'causationId' | 'traceId' | 'data'>;
export async function appendEvent(tx: Tx, e: NewEvent): Promise<EventT> {
  const envelope: EventT = { eventId: randomUUID(), schemaVersion: EVENT_SCHEMA_VERSION, occurredAt: new Date().toISOString(), classification: 'internal', evidenceMode: 'synthetic', ...e };
  await tx.query('INSERT INTO event (event_id,tenant_id,initiative_id,run_id,envelope) VALUES ($1,$2,$3,$4,$5)', [envelope.eventId, e.tenantId, e.initiativeId, e.runId, envelope]);
  return envelope;
}

/** Applies new migrations in order. An edited, already-applied migration is an error. */
export async function migrate(connectionString: string) {
  const dir = new URL('./migrations/', import.meta.url);
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock(7401)');
    await client.query('CREATE TABLE IF NOT EXISTS schema_migration (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    const applied = new Map((await client.query('SELECT name, checksum FROM schema_migration')).rows.map(r => [r.name, r.checksum]));
    const ran: string[] = [];
    for (const name of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
      const sql = readFileSync(new URL(name, dir), 'utf8'), checksum = sha256(sql);
      if (applied.has(name)) { if (applied.get(name) !== checksum) throw Error(`Migration ${name} changed after it was applied`); continue; }
      await client.query('BEGIN');
      try { await client.query(sql); await client.query('INSERT INTO schema_migration (name, checksum) VALUES ($1,$2)', [name, checksum]); await client.query('COMMIT'); }
      catch (error) { await client.query('ROLLBACK'); throw error; }
      ran.push(name);
    }
    return ran;
  } finally { await client.end(); }
}
