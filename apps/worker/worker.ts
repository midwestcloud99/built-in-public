// Durable worker. Delivery is at least once; a unique key keeps each kind of receipt to one per run.
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { activePolicy, appendEvent, holdAccess, isBusy, recordDecision, withTenant, type Access, type Tx } from '../../packages/persistence/index.ts';
import { decideChange, decideRun, type ActivePolicy, type Caller, type ChangeFacts } from '../../packages/security/policy.ts';
import { checkedProposal, fingerprint, titleOf, type Proposal } from '../../packages/module-kit/changes.ts';
import type { SteppedTask, Task, TaskReceipt } from '../../packages/module-kit/index.ts';
import { callIo, CallNotMade, CallRefused, NotConnected, PermanentError, savable } from '../../packages/module-kit/outside.ts';
import { Receipt, TERMINAL, type Action, type Role, type RunStatus } from '../../packages/contracts/index.ts';
import { log } from '../../packages/telemetry/index.ts';

const MAX_ATTEMPTS = 5, POLL_MS = 250, MAX_STEPS = 50;
/** How much longer than its calls a worker holds a job, so it can save the result. */
const SPARE_MS = 10_000;
type Job = { event_id: string; tenant_id: string; run_id: string; attempts: number; /** Only ever goes up, so it tells this claim from any later one. */ claim: number };
type RunRow = { id: string; status: RunStatus; initiative_id: string; trace_id: string; correlation_id: string; created_by: string; task: string; input: Record<string, unknown>; initiative_status: string; proposer_id: string };

/** A failure described here, so its text is safe to keep. */
class WorkerError extends Error {}
/** Other errors can quote what the other side sent, so their text is never logged or saved. */
function describe(error: Error & { code?: unknown }): string {
  if (error instanceof WorkerError) return error.message;
  if (error instanceof PermanentError) return reasonOf(error);
  if (error instanceof CallRefused) return 'call_refused';
  if (error instanceof CallNotMade) return 'call_not_made';
  return [error.name, error.code].filter(x => /^\w{1,60}$/.test(String(x ?? ''))).join(' ') || 'Error';
}
/** Where in our code it went wrong, without the message that comes before it in the stack. */
function place(error: Error) {
  const stack = error.stack ?? '', i = stack.indexOf(error.message);
  return i < 0 ? undefined : /^\s+at (.{1,200})/m.exec(stack.slice(i + error.message.length))?.[1];
}
/** A reason is a short code. Anything else a task put there is not shown. */
const reasonOf = (error: PermanentError) => /^[a-z][a-z0-9_]{0,59}$/.test(error.reason) ? error.reason : 'task_faulty';

async function load(tx: Tx, job: Job): Promise<RunRow> {
  // Lock first, then read in a second statement, so the read is not older than the wait.
  await tx.query('SELECT 1 FROM run WHERE id = $1 FOR UPDATE', [job.run_id]);
  return (await tx.query(
  `SELECT r.id, r.status, r.initiative_id, r.trace_id, r.correlation_id, r.created_by, r.task, r.input, i.status AS initiative_status, i.created_by AS proposer_id
   FROM run r JOIN initiative i ON i.id = r.initiative_id WHERE r.id = $1`, [job.run_id])).rows[0];
}
/** Access first, then the run: the lock order every module follows. The author of a run never changes, so it can be read before either. */
async function loadWithAccess(tx: Tx, job: Job): Promise<[RunRow, Access]> {
  const { rows: [run] } = await tx.query('SELECT created_by FROM run WHERE id = $1', [job.run_id]);
  // Held until this transaction ends, so a stop or suspension waits for this effect and then prevents the next one.
  const access = await holdAccess(tx, run.created_by, 'act');
  return [await load(tx, job), access];
}
const emit = (tx: Tx, job: Job, run: RunRow, type: string, data: Record<string, unknown>) => appendEvent(tx, {
  type, tenantId: job.tenant_id, initiativeId: run.initiative_id, runId: run.id, actorId: run.created_by, actorType: 'worker',
  correlationId: run.correlation_id, causationId: job.event_id, traceId: run.trace_id, data });
const setRun = (tx: Tx, id: string, status: RunStatus, reason: string | null = null) =>
  tx.query('UPDATE run SET status=$2, reason_code=$3, version=version+1, updated_at=now() WHERE id=$1', [id, status, reason]);
/** Whether this worker still has the job. Until the transaction ends, nobody else can claim it. Take it after the run's lock. */
const owns = async (tx: Tx, job: Job) => !!(await tx.query("SELECT 1 FROM outbox WHERE event_id=$1 AND claim=$2 AND status='pending' FOR UPDATE", [job.event_id, job.claim])).rowCount;
const closeJob = (tx: Tx, job: Job, status: 'done' | 'dead', error: string | null = null) =>
  tx.query('UPDATE outbox SET status=$2, last_error=$3 WHERE event_id=$1', [job.event_id, status, error]);

/** When a run ends while nobody knows how a call went, the record says so. */
async function markUnknown(tx: Tx, job: Job, run: RunRow): Promise<boolean> {
  const { rows } = await tx.query("UPDATE outside_call SET status='unknown', finished_at=now() WHERE run_id=$1 AND status='started' RETURNING step, name, key", [run.id]);
  for (const call of rows) await emit(tx, job, run, 'call.unknown', call);
  return rows.length > 0;
}

type Verdict = { action: string; allow: boolean; review?: boolean; reasonCode: string; policyVersion: number | null };
const decided = (tx: Tx, job: Job, run: RunRow, verdict: Verdict, resourceId: string) =>
  recordDecision(tx, { ...verdict, tenantId: job.tenant_id, actorId: run.created_by, resourceId, correlationId: run.correlation_id });
/** Records why the run may not go on, and ends it. */
async function cancel(tx: Tx, job: Job, run: RunRow, verdict: Verdict, resourceId = run.initiative_id) {
  await decided(tx, job, run, verdict, resourceId);
  await markUnknown(tx, job, run);
  await setRun(tx, run.id, 'cancelled', verdict.reasonCode);
  await emit(tx, job, run, 'run.cancelled', { reasonCode: verdict.reasonCode, policyVersion: verdict.policyVersion });
  await closeJob(tx, job, 'done');
}

/** Checked again here because access may have changed since the run was queued. Returns who may go on and under which policy, or null. */
async function stillAuthorized(tx: Tx, job: Job, run: RunRow, { role, stopped }: Access, task: Task): Promise<{ who: Caller; policy: ActivePolicy } | null> {
  const policy = await activePolicy(tx), who = { actorId: run.created_by, role, stopped };
  const verdict = role
    ? decideRun(policy, who, { id: run.initiative_id, proposerId: run.proposer_id, status: run.initiative_status }, task.action)
    : { action: 'run.start', allow: false, reasonCode: 'access_revoked', policyVersion: null };
  if (verdict.allow) return { who, policy };
  await cancel(tx, job, run, verdict);
  return null;
}

const taskFor = (tasks: Map<string, Task>, run: RunRow) => { const task = tasks.get(run.task); if (!task) throw new WorkerError(`No worker code for task ${run.task}`); return task; };

type Ready = { run: RunRow; policyVersion: number; task: Task; who: Caller; policy: ActivePolicy };
/** The start of every transaction that does work: the job is still ours, the run is open and the person may still do it. Null means leave it. */
async function ready(tx: Tx, tasks: Map<string, Task>, job: Job): Promise<Ready | null> {
  const [run, access] = await loadWithAccess(tx, job);
  if (!await owns(tx, job)) return null;
  if (TERMINAL.includes(run.status)) { await closeJob(tx, job, 'done'); return null; }
  const task = taskFor(tasks, run), may = await stillAuthorized(tx, job, run, access, task);
  return may && { run, policyVersion: may.policy!.version, task, ...may };
}
const context = (tx: Tx, job: Job, run: RunRow) => ({ tx, tenantId: job.tenant_id, runId: run.id, initiativeId: run.initiative_id, actorId: run.created_by, traceId: run.trace_id, input: run.input });

async function finish(tx: Tx, job: Job, { run, policyVersion }: Ready, receipts: TaskReceipt[], approvalId?: string) {
  for (const { kind, result } of receipts) {
    Receipt.pick({ kind: true, result: true }).parse({ kind, result });
    const receiptId = randomUUID();
    await tx.query('INSERT INTO effect_receipt (id,tenant_id,run_id,kind,result) VALUES ($1,$2,$3,$4,$5)', [receiptId, job.tenant_id, run.id, kind, result]);
    await emit(tx, job, run, 'effect.committed', { receiptId, kind, policyVersion, ...(approvalId ? { approvalId } : {}) });
  }
  await setRun(tx, run.id, 'completed');
  await emit(tx, job, run, 'run.completed', { attempt: job.attempts });
  await closeJob(tx, job, 'done');
}

type Approval = { id: string; tenant_id: string; action: Action; change_name: string | null; record_id: string; revision: string; payload: Record<string, unknown>; source: string | null; agent_version_id: string | null; policy_version: number; requested_by: string; status: string; void_reason: string | null; approver_id: string | null; issued: number | null; expires: number; now: number };
/** The run's approval, with the time read after every lock this transaction holds. If the clock stepped back, the time is never before the decision. */
const approvalOf = async (tx: Tx, run: RunRow) => (await tx.query(`SELECT *, extract(epoch FROM decided_at)::float8 AS issued, extract(epoch FROM expires_at)::float8 AS expires, extract(epoch FROM greatest(clock_timestamp(), decided_at))::float8 AS now FROM approval WHERE run_id = $1`, [run.id])).rows[0] as Approval | undefined;
/** Why an approval ended without being used, or null. */
const endedBecause = (a: Approval) => a.status === 'rejected' ? 'approval_rejected' : a.status === 'void' ? a.void_reason : a.status === 'expired' || a.expires <= a.now ? 'approval_expired' : null;
/** A waiting run was woken. Returns whether to go on: not if nobody has decided yet, and not if the answer was no. */
async function decidedYes(tx: Tx, job: Job, { run, policyVersion }: Ready): Promise<boolean> {
  const a = await approvalOf(tx, run);
  if (!a) throw new WorkerError('A waiting run has no approval');
  const reasonCode = endedBecause(a);
  if (reasonCode) await cancel(tx, job, run, { action: a.action, allow: false, reasonCode, policyVersion }, a.record_id);
  else if (a.status === 'waiting') await sleep(tx, job);
  return !reasonCode && a.status !== 'waiting';
}
/** The job is due again when the approval ends. A decision wakes it earlier, in the database. Waiting uses up no attempts. */
const sleep = (tx: Tx, job: Job) => tx.query('UPDATE outbox SET attempts = 0, available_at = (SELECT expires_at FROM approval WHERE run_id = $2) WHERE event_id = $1', [job.event_id, job.run_id]);

/** Asks a person to approve a change. Once someone has, checks everything again and makes exactly that change, in this transaction. */
async function change(tx: Tx, job: Job, now: Ready, next: Proposal) {
  const { run, policy, who, policyVersion } = now, settings = (now.task as SteppedTask).changes?.find(c => c.name === next.change);
  if (!settings) throw new PermanentError('task_faulty');
  const proposal = checkedProposal(settings, next), { recordId, agentVersionId } = proposal, c = context(tx, job, run);
  // Read first: it locks the record, so nothing below can be out of date.
  const revision = await settings.revision(c, recordId);
  const { rows: [agent] } = await tx.query("SELECT v.author_id, a.owner_id, v.status = 'active' AND can_own_agents(a.owner_id) AS ready FROM agent_version v JOIN agent a ON a.id = v.agent_id WHERE v.id = $1", [agentVersionId]);
  const a = await approvalOf(tx, run), approver = a?.approver_id ? await holdAccess(tx, a.approver_id, 'read') : null;
  // A quote from a restricted record is never saved. The record stays locked, so it cannot become restricted before this is.
  if (proposal.source !== null && (await tx.query('SELECT record_restricted($1) AS yes', [recordId])).rows[0].yes) return cancel(tx, job, run, { action: settings.action, allow: false, reasonCode: 'record_restricted', policyVersion }, recordId);
  const facts: Omit<ChangeFacts, 'action' | 'policyVersion'> = {
    tenant: job.tenant_id, change: settings.name, recordId, revision, payloadHash: proposal.hash, source: proposal.source, requestedBy: run.created_by, agentVersion: agentVersionId, agentReady: agentVersionId === null || agent?.ready === true, authors: agent ? [agent.author_id, agent.owner_id] : [],
    receiptExists: !!(await tx.query('SELECT 1 FROM effect_receipt WHERE run_id = $1', [run.id])).rowCount, cancelled: TERMINAL.includes(run.status), now: a?.now ?? Date.now() / 1000,
    // The hash of what is stored, because that is what the approver saw.
    approval: a ? { ended: endedBecause(a), tenant: a.tenant_id, action: a.action, change: a.change_name, recordId: a.record_id, revision: a.revision, payloadHash: fingerprint(a.change_name, a.payload), source: a.source, requestedBy: a.requested_by, agentVersion: a.agent_version_id, policyVersion: a.policy_version,
      approver: a.approver_id, approverActive: !!approver?.role, approverRole: approver?.role ?? null as Role | null, issuedAt: a.issued, expiresAt: a.expires, used: a.status === 'used' } : null,
  };
  const verdict = { ...decideChange(policy, who, settings.action, facts), action: settings.action };
  if (!verdict.allow && !verdict.review) return cancel(tx, job, run, verdict, recordId);
  await decided(tx, job, run, verdict, recordId);
  if (!a) {
    const id = randomUUID();
    await tx.query('INSERT INTO approval (id,tenant_id,run_id,action,record_id,revision,payload,payload_hash,source,agent_version_id,policy_version,requested_by,change_name,change_title) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',
      [id, job.tenant_id, run.id, settings.action, recordId, revision, proposal.payload, proposal.hash, proposal.source, agentVersionId, policyVersion, run.created_by, settings.name, titleOf(settings)]);
    await setRun(tx, run.id, 'waiting', verdict.reasonCode);
    await emit(tx, job, run, 'approval.requested', { approvalId: id, action: settings.action, change: settings.name, recordId, payloadHash: proposal.hash, policyVersion });
    return void await sleep(tx, job);
  }
  const receipts = await settings.apply(c, recordId, proposal.payload);
  if (!receipts.length) throw new PermanentError('task_faulty');
  // Last, so a change that was slow to make cannot outlive its approval. If this fails, the change is undone.
  if (!(await tx.query('SELECT use_approval($1) AS used', [a.id])).rows[0].used) throw new WorkerError('The approval could no longer be used');
  await finish(tx, job, now, receipts, a.id);
}

type Call = { step: string; name: string; key: string; request: Record<string, unknown>; /** An earlier attempt may have sent it. */ unsure: boolean; /** Find out what happened instead of sending. */ ask: boolean; deadline: number };
/** Asks the task what to do next. Saves the call to make, or returns null: the run is finished or refused, or waits for a person. */
async function plan(tx: Tx, tasks: Map<string, Task>, job: Job): Promise<{ call: Call; task: SteppedTask } | null> {
  const now = await ready(tx, tasks, job);
  if (!now) return null;
  const { run, task } = now;
  if (!('next' in task)) { await finish(tx, job, now, await task.execute(context(tx, job, run))); return null; }
  const saved = (await tx.query("SELECT step, status, result FROM outside_call WHERE run_id=$1", [run.id])).rows as { step: string; status: string; result: Record<string, unknown> }[];
  // Nothing is decided while the outcome of a call is unknown. That call is settled first, whatever the task would do now.
  const open = saved.find(s => s.status === 'started');
  let step = open?.step;
  if (!step) {
    const next = await task.next({ ...context(tx, job, run), results: Object.fromEntries(saved.filter(s => s.status === 'succeeded').map(s => [s.step, s.result])) });
    // Once a change was asked for, the run may finish only by making it. Otherwise it would look as if it had been made.
    if ('receipts' in next && await approvalOf(tx, run)) throw new PermanentError('approval_not_used');
    if ('receipts' in next) { await finish(tx, job, now, next.receipts); return null; }
    if ('change' in next) { await change(tx, job, now, next); return null; }
    if ('stop' in next) { await cancel(tx, job, run, { action: next.action, allow: false, reasonCode: next.stop, policyVersion: now.policyVersion }, next.recordId); return null; }
    step = next.step;
    const before = saved.find(s => s.step === step);
    if (before?.status === 'succeeded') throw new PermanentError('task_faulty');
    if (!before && saved.length >= MAX_STEPS) throw new PermanentError('too_many_steps');
    if (!before) await tx.query('INSERT INTO outside_call (tenant_id,run_id,step,name,request) VALUES ($1,$2,$3,$4,$5)', [job.tenant_id, run.id, step, next.call, next.request]);
  }
  // The saved request is sent, not a newer one: a key must always mean the same request.
  const { rows: [{ name, key, request }] } = await tx.query("UPDATE outside_call SET status='started', started_at=now() WHERE run_id=$1 AND step=$2 RETURNING name, key, request", [run.id, step]);
  const settings = task.calls[name];
  if (!settings) throw new PermanentError('task_faulty');
  if (open && settings.repeat === 'never') throw new PermanentError('outcome_unknown');
  const ask = !!open && settings.repeat === 'check', holdMs = settings.timeoutMs + SPARE_MS;
  // Counted from this moment, not from the start of the transaction: next() may have been slow.
  await tx.query("UPDATE outbox SET available_at = clock_timestamp() + $2 * interval '1 millisecond' WHERE event_id=$1", [job.event_id, holdMs]);
  await emit(tx, job, run, ask ? 'call.asked' : 'call.started', { step, name, key, repeated: saved.some(s => s.step === step), policyVersion: now.policyVersion });
  return { task, call: { step, name, key, request, unsure: !!open, ask, deadline: Date.now() + holdMs - SPARE_MS } };
}

/** Ends a run that cannot succeed, in the caller's transaction. */
async function fail(tx: Tx, job: Job, run: RunRow, error: Error) {
  if (TERMINAL.includes(run.status)) return closeJob(tx, job, 'done');
  const reasonCode = await markUnknown(tx, job, run) ? 'outcome_unknown' : error instanceof PermanentError ? reasonOf(error) : 'attempts_exhausted';
  await setRun(tx, run.id, 'failed', reasonCode);
  await emit(tx, job, run, 'run.failed', { reasonCode, attempts: job.attempts });
  await closeJob(tx, job, 'dead', describe(error));
}

/** Tries again while the organization is busy, because an outcome that is not saved is lost. */
async function patiently<T>(save: () => Promise<T>, tries = 3): Promise<T> {
  try { return await save(); } catch (e) { if (!isBusy(e) || tries === 1) throw e; }
  return patiently(save, tries - 1);
}

/** Records how a call ended. It happened whatever has changed since, so this checks only that the job is still ours.
 *  A failure that ends the run is saved with it, so a crash cannot keep one and lose the other. Returns whether to go on. */
const record = (pool: pg.Pool, job: Job, call: Call, status: 'succeeded' | 'refused' | 'not_made', result: string | null = null, failure?: PermanentError) => patiently(() => withTenant(pool, job.tenant_id, async tx => {
  // Ending the run needs the organization's lock (see recordFailure). An outcome alone is saved without it.
  const run = failure ? (await loadWithAccess(tx, job))[0] : await load(tx, job);
  if (!await owns(tx, job)) return false;
  await tx.query('UPDATE outside_call SET status=$3, result=$4, finished_at=now() WHERE run_id=$1 AND step=$2', [job.run_id, call.step, status, result]);
  await emit(tx, job, run, `call.${status}`, { step: call.step, name: call.name, key: call.key });
  if (failure) { logFailure(job, failure); await fail(tx, job, run, failure); }
  return !failure;
}));

/** Makes one call with no transaction open. Returns whether to go on with this job. */
async function makeCall(pool: pg.Pool, job: Job, task: SteppedTask, call: Call): Promise<boolean> {
  const settings = task.calls[call.name]!, sent = { count: 0 };
  const limited = async (what: typeof settings.send) => {
    // A computer that slept since the plan was saved may no longer have the job.
    if (Date.now() + settings.timeoutMs > call.deadline + SPARE_MS / 2) throw new CallNotMade('Too late to start this call');
    const stop = new AbortController(); let timer!: NodeJS.Timeout;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new WorkerError(`No answer within ${settings.timeoutMs} ms`)), settings.timeoutMs); });
    // Once this ends, code still running inside the call can send nothing more.
    try { return await Promise.race([what(call.request, callIo(settings, call.key, stop.signal, sent)), late]); } finally { clearTimeout(timer); stop.abort(); }
  };
  let answer: unknown;
  if (call.ask) {
    // Whatever goes wrong while asking, the call may still have happened.
    answer = await limited(settings.check!).catch((e: Error) => { throw new WorkerError(`Could not find out what happened: ${describe(e)}`); });
    if (answer === undefined) throw new WorkerError('Could not find out what happened: check() returned nothing');
    // It did not happen. Sending it takes a new decision, because access may have changed while asking.
    if (answer === null) return record(pool, job, call, 'not_made');
  } else try { answer = await limited(settings.send); } catch (error) {
    // The call's own code may say that nothing happened. An error raised here, or by a mistake in that code, proves nothing once a request has left.
    const unproven = (error instanceof PermanentError || error instanceof NotConnected) && sent.count > 0;
    // Nor does this attempt failing undo an earlier one that may have happened.
    if (!call.unsure && !unproven) {
      if (error instanceof CallRefused) return record(pool, job, call, 'refused', null, new PermanentError('call_refused'));
      if (error instanceof PermanentError) return record(pool, job, call, 'not_made', null, error);
      if (error instanceof CallNotMade) await record(pool, job, call, 'not_made');
    }
    throw error;
  }
  const text = savable(settings.result, answer);
  return record(pool, job, call, 'succeeded', text, text === null ? new PermanentError('result_invalid') : undefined);
}

const logFailure = (job: Job, error: Error) => log('worker', 'job failed', { tenantId: job.tenant_id, runId: job.run_id, attempt: job.attempts, error: describe(error), place: place(error) });

async function processJob(pool: pg.Pool, tasks: Map<string, Task>, job: Job, signal: AbortSignal, afterStart?: () => void | Promise<void>) {
  const started = await withTenant(pool, job.tenant_id, async tx => {
    const now = await ready(tx, tasks, job);
    if (!now) return false;
    const { run, policyVersion } = now;
    if (run.status === 'waiting' && !await decidedYes(tx, job, now)) return false;
    if (run.status !== 'running') await setRun(tx, run.id, 'running');
    // Why a run is picked up again: its last attempt failed and said so, or its worker is gone. The note is used up here, so it cannot explain a later one.
    const { rows: [{ failed }] } = await tx.query('SELECT last_error IS NOT NULL AS failed FROM outbox WHERE event_id=$1', [job.event_id]);
    if (failed) await tx.query('UPDATE outbox SET last_error=NULL WHERE event_id=$1', [job.event_id]);
    await emit(tx, job, run, run.status === 'queued' ? 'run.started' : run.status === 'waiting' ? 'run.continued' : 'run.resumed', { attempt: job.attempts, policyVersion, ...(run.status === 'running' ? { after: failed ? 'failure' : 'restart' } : {}) });
    return true;
  });
  if (!started) return;
  await afterStart?.();
  for (;;) {
    // A worker told to stop finishes the call it is making and starts nothing more.
    if (signal.aborted) return handOver(pool, job);
    const next = await withTenant(pool, job.tenant_id, tx => plan(tx, tasks, job));
    if (!next) break;
    if (!await makeCall(pool, job, next.task, next.call)) return;
  }
  log('worker', 'work saved', { tenantId: job.tenant_id, runId: job.run_id, attempt: job.attempts });
}

async function recordFailure(pool: pg.Pool, job: Job, error: Error) {
  logFailure(job, error);
  await withTenant(pool, job.tenant_id, async tx => {
    // Ending a run also ends its approval, as a stop does. Both take the organization's lock before anything else, so neither waits for the other half way.
    const [run] = await loadWithAccess(tx, job);
    // Another worker may have taken this job, or finished it, after our lease expired.
    if (!await owns(tx, job)) return;
    if (TERMINAL.includes(run.status)) return closeJob(tx, job, 'done');
    if (job.attempts < MAX_ATTEMPTS && !(error instanceof PermanentError)) {
      await tx.query("UPDATE outbox SET last_error=$2, available_at = now() + $3 * interval '1 second' WHERE event_id=$1", [job.event_id, describe(error), 2 ** job.attempts]);
      return;
    }
    await fail(tx, job, run, error);
  });
}

/** Leaves the rest of this run for the next worker, at once. Stopping in order does not use up an attempt. */
async function handOver(pool: pg.Pool, job: Job) {
  await withTenant(pool, job.tenant_id, tx => tx.query("UPDATE outbox SET attempts = greatest(attempts - 1, 0), available_at = now() WHERE event_id=$1 AND claim=$2 AND status='pending'", [job.event_id, job.claim]));
  log('worker', 'stopped before the next step', { tenantId: job.tenant_id, runId: job.run_id, attempt: job.attempts });
}

/** The organization was busy, so nothing of this attempt was saved and it is given back. Its other jobs wait too, so the worker can serve other organizations. */
const putBack = (pool: pg.Pool, job: Job) => withTenant(pool, job.tenant_id, async tx => {
  await tx.query("UPDATE outbox SET attempts = attempts - 1, last_error = 'The organization was busy', available_at = now() + interval '3 seconds' WHERE event_id=$1 AND claim=$2 AND status='pending'", [job.event_id, job.claim]);
  // Only ever later, so a job another worker is holding keeps its lease. Rows another worker is updating are skipped, so two workers cannot block each other.
  await tx.query("UPDATE outbox SET available_at = now() + interval '3 seconds' WHERE event_id IN (SELECT event_id FROM outbox WHERE event_id<>$1 AND status='pending' AND available_at < now() + interval '3 seconds' FOR UPDATE SKIP LOCKED)", [job.event_id]);
});

export type WorkerOptions = { signal: AbortSignal; leaseMs: number; afterStart?: () => void | Promise<void> };
export async function runWorker(pool: pg.Pool, tasks: Map<string, Task>, { signal, leaseMs, afterStart }: WorkerOptions) {
  while (!signal.aborted) {
    let job: Job | undefined;
    try {
      job = (await pool.query('SELECT * FROM claim_job($1)', [leaseMs])).rows[0];
      // A job that keeps killing its worker never reaches the catch below, so the limit is checked before any work.
      if (job && job.attempts > MAX_ATTEMPTS) await recordFailure(pool, job, new WorkerError('The worker stopped during every attempt'));
      else if (job) await processJob(pool, tasks, job, signal, afterStart);
    } catch (thrown) {
      const error = thrown instanceof Error ? thrown : new WorkerError('The task threw something that is not an error');
      // If the failure cannot be recorded (database down), the lease expires and the job is claimed again.
      const again = (e: unknown) => { if (isBusy(e)) return putBack(pool, job!); throw e; };
      if (job) await (isBusy(error) ? putBack(pool, job) : recordFailure(pool, job, error).catch(again)).catch(() => {});
      else log('worker', 'waiting for database', { error: error.message });
    }
    if (!job) await new Promise(resolve => setTimeout(resolve, POLL_MS));
  }
}
