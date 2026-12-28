import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import type pg from 'pg';
import { ACTIONS, CONTRACT_VERSION, IdParams, type AcceptInvitationBody, type Action, type LoginBody, type CreateInitiativeBody, type DecisionQuery, type PageQuery, type Principal, type RouteSpec, type StartRunBody } from '../../packages/contracts/index.ts';
import { buildOpenApi } from '../../packages/contracts/openapi.ts';
import { activePolicy, appendEvent, holdAccess, isBusy, recordDecision, withTenant, type Tx } from '../../packages/persistence/index.ts';
import { ApiError, authorize, caller, checkModules, collectTasks, event, guarded, lockMode, notFound, ok, recorded, refuse, type Ctx, type Handler, type PlatformModule, type Start, type Result, type Task } from '../../packages/module-kit/index.ts';
import { busy, limitPerKey } from './limit.ts';
import { allRoutes, MODULES } from '../../modules/registry.ts';
import { decide, decideRun, permits } from '../../packages/security/policy.ts';
import { hashPassword, newToken, sha256, verifyPassword } from '../../packages/security/credentials.ts';
import { log, newTraceId } from '../../packages/telemetry/index.ts';
import type { z } from 'zod';

const COOKIE = 'platform_session';
const SESSION_HOURS = 8;
const PAGE = 100;

const INITIATIVE = `SELECT i.id, i.title, i.problem, i.status, i.version, i.created_by AS "proposerId", p.name AS "createdBy", a.name AS "approvedBy",
  i.evidence_mode AS "evidenceMode", i.created_at AS "createdAt", i.updated_at AS "updatedAt",
  o.name AS owner, i.hard_cost_cents::float8 AS "hardCostCents", i.roi_months AS "roiMonths", to_char(i.start_date, 'YYYY-MM-DD') AS "startDate", to_char(i.target_date, 'YYYY-MM-DD') AS "targetDate"
  FROM initiative i JOIN app_user p ON p.id = i.created_by JOIN app_user o ON o.id = i.owner_id LEFT JOIN app_user a ON a.id = i.approved_by`;
const RUN = `SELECT r.id, r.initiative_id AS "initiativeId", i.title AS "initiativeTitle", r.task, r.input, r.status, r.reason_code AS "reasonCode", r.policy_version AS "policyVersion",
  r.trace_id AS "traceId", u.name AS "createdBy", r.version, r.created_at AS "createdAt", r.updated_at AS "updatedAt",
  (SELECT coalesce(json_agg(json_build_object('id', e.id, 'kind', e.kind, 'result', e.result,
    'committedAt', to_char(e.committed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ORDER BY e.committed_at, e.kind), '[]') FROM effect_receipt e WHERE e.run_id = r.id) AS receipts
  FROM run r JOIN initiative i ON i.id = r.initiative_id JOIN app_user u ON u.id = r.created_by`;
const one = async (tx: Tx, sql: string, id: string) => (await tx.query(`${sql} WHERE ${sql === RUN ? 'r' : 'i'}.id = $1`, [id])).rows[0];

type Read = Extract<Action, `${string}.read`>;
const readOne = (action: Read, sql: string, shown = (row: any) => row): Handler => async c => {
  const verdict = await authorize(c, action, c.id);
  if (!verdict.allow) return refuse(c, 403, 'forbidden', verdict.reasonCode);
  const row = await one(c.tx, sql, c.id);
  return row ? ok(shown(row)) : notFound(c, action, c.id);
};
const readMany = (action: Read, sql: string, table: string, alias: string, shown = (row: any) => row): Handler => async c => {
  const verdict = await authorize(c, action, null);
  if (!verdict.allow) return refuse(c, 403, 'forbidden', verdict.reasonCode);
  const { before } = c.req.query as z.infer<typeof PageQuery>;
  const { rows } = await c.tx.query(`${sql} WHERE $1::uuid IS NULL OR (${alias}.created_at, ${alias}.id) < (SELECT created_at, id FROM ${table} WHERE id = $1)
    ORDER BY ${alias}.created_at DESC, ${alias}.id DESC LIMIT ${PAGE + 1}`, [before ?? null]);
  return ok({ items: rows.slice(0, PAGE).map(shown), nextCursor: rows.length > PAGE ? rows[PAGE - 1].id : null });
};

const HANDLERS: Record<string, Handler> = {
  'GET /api/v1/session': async c => {
    const policy = await activePolicy(c.tx);
    // Used to decide which buttons to show. The server still checks every request.
    return ok({ ...c.who, allowedActions: ACTIONS.filter(action => permits(policy, { ...caller(c), action }).allow), platformStopped: c.access.stopped !== false });
  },
  'POST /api/v1/session/revoke': async c => {
    await c.tx.query('SELECT end_session($1)', [sha256(c.req.cookies[COOKIE]!)]);
    return ok({ revoked: true });
  },
  'GET /api/v1/initiatives': readMany('initiative.read', INITIATIVE, 'initiative', 'i'),
  'GET /api/v1/initiatives/:id': readOne('initiative.read', INITIATIVE),
  'POST /api/v1/initiatives': async c => {
    const verdict = await authorize(c, 'initiative.create', null);
    if (!verdict.allow) return refuse(c, 403, 'forbidden', verdict.reasonCode);
    const body = c.req.body as z.infer<typeof CreateInitiativeBody>, id = randomUUID();
    // Someone whose access has ended cannot answer for anything. Another organization's people are not visible here at all.
    if (body.ownerId && !(await c.tx.query("SELECT 1 FROM membership WHERE user_id = $1 AND status = 'active'", [body.ownerId])).rowCount) throw new ApiError(422, 'invalid', 'owner_not_found', 'The owner is not an active person in this organization.');
    await c.tx.query('INSERT INTO initiative (id,tenant_id,title,problem,created_by,owner_id,hard_cost_cents,roi_months,start_date,target_date) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [id, c.who.tenantId, body.title, body.problem, c.who.userId, body.ownerId ?? c.who.userId, body.hardCostCents ?? null, body.roiMonths ?? null, body.startDate ?? null, body.targetDate ?? null]);
    await event(c, 'initiative.proposed', id, null, newTraceId(), {});
    return ok(await one(c.tx, INITIATIVE, id), 201);
  },
  'POST /api/v1/initiatives/:id/approve': async c => {
    await c.tx.query('SELECT 1 FROM initiative WHERE id = $1 FOR UPDATE', [c.id]);
    const found = await one(c.tx, INITIATIVE, c.id);
    if (!found) return notFound(c, 'initiative.approve', c.id);
    const verdict = await authorize(c, 'initiative.approve', c.id, { id: found.id, proposerId: found.proposerId, status: found.status });
    if (verdict.reasonCode === 'not_awaiting_decision') return refuse(c, 409, 'conflict', verdict.reasonCode);
    if (!verdict.allow) return refuse(c, 403, 'forbidden', verdict.reasonCode);
    await c.tx.query("UPDATE initiative SET status = 'approved', approved_by = $2, version = version + 1, updated_at = now() WHERE id = $1", [c.id, c.who.userId]);
    await event(c, 'initiative.approved', c.id, null, newTraceId(), { policyVersion: verdict.policyVersion });
    return ok(await one(c.tx, INITIATIVE, c.id));
  },
  'GET /api/v1/decisions': async c => {
    const verdict = await authorize(c, 'decision.read', null);
    if (!verdict.allow) return refuse(c, 403, 'forbidden', verdict.reasonCode);
    const { before, refusals } = c.req.query as z.infer<typeof DecisionQuery>;
    // `hidden`: a document this same person was refused. Here too they are not told whether it exists. Everyone else who may read decisions is.
    const { rows } = await c.tx.query(`SELECT d.id, u.name AS actor, d.action, CASE WHEN NOT h.hidden THEN d.resource_id END AS "resourceId", d.outcome, CASE WHEN h.hidden THEN 'not_found' ELSE d.reason_code END AS "reasonCode",
        d.policy_version AS "policyVersion", d.correlation_id AS "correlationId", d.decided_at AS "decidedAt"
      FROM policy_decision d JOIN app_user u ON u.id = d.actor_id CROSS JOIN LATERAL (SELECT d.actor_id = $2 AND d.action = 'document.read' AND d.reason_code IN ('not_found', 'not_on_access_list') AS hidden) h
      WHERE ($1::uuid IS NULL OR (d.decided_at, d.id) < (SELECT decided_at, id FROM policy_decision WHERE id = $1)) AND ($3::boolean IS NOT TRUE OR d.outcome <> 'allow')
      ORDER BY d.decided_at DESC, d.id DESC LIMIT ${PAGE + 1}`, [before ?? null, c.who.userId, refusals === 'true']);
    return ok({ items: rows.slice(0, PAGE), nextCursor: rows.length > PAGE ? rows[PAGE - 1].id : null });
  },
};

/** A run as it is shown: without the input fields its task keeps to itself. Every run that leaves this server is read here, in runHandlers() and at the end of startRun(). */
const plain = (tasks: Map<string, Task>) => (run: any) => { const hides = tasks.get(run.task)?.hides; return hides?.length ? { ...run, input: Object.fromEntries(Object.entries(run.input).filter(([k]) => !hides.includes(k))) } : run; };
const runHandlers = (tasks: Map<string, Task>): Record<string, Handler> => {
  const readRun = readOne('run.read', RUN, plain(tasks));
  return {
    'GET /api/v1/runs': readMany('run.read', RUN, 'run', 'r', plain(tasks)),
    'GET /api/v1/runs/:id': readRun,
    'GET /api/v1/runs/:id/events': async c => {
      const run = await readRun(c);
      if (run.status !== 200) return run;
      return ok({ items: (await c.tx.query('SELECT envelope FROM event WHERE run_id = $1 ORDER BY seq', [c.id])).rows.map(r => r.envelope) });
    },
    'POST /api/v1/runs': startRun(tasks),
  };
};
const startRun = (tasks: Map<string, Task>): Handler => async c => {
  const { initiativeId, task, input } = c.req.body as z.infer<typeof StartRunBody>;
  const initiative = await one(c.tx, INITIATIVE, initiativeId);
  if (!initiative) return notFound(c, 'run.start', initiativeId);
  const decision = decideRun(await activePolicy(c.tx), caller(c), { id: initiative.id, proposerId: initiative.proposerId, status: initiative.status }, tasks.get(task)!.action);
  // An allowed start is always recorded, even when the task only reads. A refusal names the action that was missing.
  if (decision.allow && decision.action !== 'run.start') await recorded(c, 'run.start', initiativeId, decision);
  const verdict = await recorded(c, decision.action, initiativeId, decision);
  const id = randomUUID(), traceId = newTraceId();
  await c.tx.query('INSERT INTO run (id,tenant_id,initiative_id,status,reason_code,policy_version,trace_id,correlation_id,created_by,task,input) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
    [id, c.who.tenantId, initiativeId, verdict.allow ? 'queued' : 'denied', verdict.allow ? null : verdict.reasonCode, verdict.policyVersion, traceId, c.correlationId, c.who.userId, task, input]);
  if (!verdict.allow) {
    await event(c, 'policy.denied', initiativeId, id, traceId, { task, action: verdict.action, reasonCode: verdict.reasonCode, policyVersion: verdict.policyVersion });
    return refuse(c, 403, 'forbidden', verdict.reasonCode, id);
  }
  const queued = await event(c, 'run.queued', initiativeId, id, traceId, { task, policyVersion: verdict.policyVersion });
  // Same transaction as the run, so a run can never exist without its job.
  await c.tx.query('INSERT INTO outbox (event_id,tenant_id,run_id) VALUES ($1,$2,$3)', [queued.eventId, c.who.tenantId, id]);
  return ok(plain(tasks)(await one(c.tx, RUN, id)), 202);
};

/** Runs a write once per key. A repeat returns the first answer; reusing a key for a different request is refused. */
async function once(c: Ctx, route: string, work: () => Promise<Result>): Promise<Result> {
  const key = c.req.headers['idempotency-key'];
  if (typeof key !== 'string' || !/^[\w-]{8,100}$/.test(key)) throw new ApiError(400, 'bad_request', 'idempotency_key_required', 'Send an Idempotency-Key header of 8 to 100 letters, digits, - or _.');
  const hash = sha256(JSON.stringify([route, c.id, c.req.body ?? null]));
  const scope = [c.who.tenantId, c.who.userId, key];
  const { rowCount } = await c.tx.query('INSERT INTO idempotency (tenant_id,actor_id,key,request_hash) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [...scope, hash]);
  if (!rowCount) {
    const { rows: [prior] } = await c.tx.query('SELECT request_hash, status, response FROM idempotency WHERE tenant_id=$1 AND actor_id=$2 AND key=$3', scope);
    if (prior.request_hash !== hash) throw new ApiError(409, 'conflict', 'idempotency_key_reused', 'This Idempotency-Key was used for a different request.');
    return { status: prior.status, body: prior.response };
  }
  const result = await work();
  await c.tx.query('UPDATE idempotency SET status=$4, response=$5 WHERE tenant_id=$1 AND actor_id=$2 AND key=$3', [...scope, result.status, JSON.stringify(result.body)]);
  return result;
}

/** `open` names the organizations whose people anyone who reaches this server may act as, without a password. Only for work on one's own computer, where every account is synthetic and its password is printed anyway. */
export async function createServer(pool: pg.Pool, modules: readonly PlatformModule[] = MODULES, open?: readonly { id: string; name: string }[]) {
  checkModules(modules);
  const tasks = collectTasks(modules), routes = allRoutes(modules);
  const handlers: Record<string, Handler> = { ...HANDLERS, ...runHandlers(tasks), ...Object.fromEntries(modules.flatMap(m => (m.routes ?? []).map(r => [`${r.spec.method} ${r.spec.path}`, guarded(r)]))) };
  const declared = new Map<string, Action>(modules.flatMap(m => (m.routes ?? []).map(r => [`${r.spec.method} ${r.spec.path}`, r.action] as const)));
  // Shares of the pool's 10 connections. A change may wait 20 seconds for work in progress, so it waits in line as long.
  const limited = limitPerKey(4, 2000), changes = limitPerKey(2, 20_000);
  const app = Fastify({ logger: false, bodyLimit: 16_384, genReqId: () => randomUUID(),
    // Requests the router itself cannot read, such as a broken URL, get the published error shape too.
    frameworkErrors: (_error, req, reply) => { void (reply as unknown as FastifyReply).status(400).header('x-correlation-id', req.id).send({ error: { code: 'bad_request', reason: 'invalid_request', message: 'The request could not be read.', correlationId: req.id } }); } });
  await app.register(cookie);
  const openapi = buildOpenApi(routes);

  const principal = async (req: FastifyRequest): Promise<Principal> => {
    const token = req.cookies[COOKIE];
    // Looked up on every request, so suspension and sign-out take effect on the next call.
    const row = token ? (await pool.query('SELECT * FROM resolve_session($1)', [sha256(token)])).rows[0] : null;
    if (!row) throw new ApiError(401, 'unauthenticated', 'sign_in_required', 'Sign in to continue.');
    return { userId: row.user_id, name: row.name, tenantId: row.tenant_id, tenantName: row.tenant_name, role: row.role };
  };

  app.addHook('onRequest', async (req, reply) => {
    reply.headers({
      'x-correlation-id': req.id, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    });
    if (req.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
    // Without sign-in the server answers only to its own name. A page elsewhere that points a name of its own at this computer is refused.
    if (open && req.url.startsWith('/api/') && !/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host ?? '')) throw new ApiError(403, 'forbidden', 'cross_origin', 'This address is not accepted.');
    if (req.method !== 'GET' && req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) throw new ApiError(403, 'forbidden', 'cross_origin', 'Cross-origin requests are not accepted.');
  });
  app.addHook('onResponse', async (req, reply) => {
    if (req.url.startsWith('/api/')) log('api', 'request', { correlationId: req.id, method: req.method, route: req.routeOptions.url, status: reply.statusCode, ms: Math.round(reply.elapsedTime) });
  });
  app.setErrorHandler((error: Error & { statusCode?: number }, req, reply) => {
    let e = error instanceof ApiError ? error : null;
    if (!e && error.statusCode && error.statusCode < 500) e = new ApiError(error.statusCode, 'bad_request', 'invalid_request', 'The request could not be read.');
    if (!e && isBusy(error)) { e = busy(); }
    if (!e) { log('api', 'error', { correlationId: req.id, error: error.message }); e = new ApiError(500, 'internal', 'unexpected', 'Something went wrong. Quote the correlation ID when reporting it.'); }
    if (e.status === 503) reply.header('retry-after', '2');
    reply.status(e.status).send({ error: { code: e.code, reason: e.reason, message: e.message, correlationId: req.id } });
  });

  const publicHandlers: Record<string, (req: FastifyRequest, reply: { setCookie: Function }) => Promise<unknown>> = {
    'GET /api/v1/health': async () => { await pool.query('SELECT 1'); return { status: 'ok', contractVersion: CONTRACT_VERSION }; },
    'GET /api/v1/openapi.json': async () => openapi,
    'POST /api/v1/session': async (req, reply) => {
      const { email, password } = req.body as z.infer<typeof LoginBody>;
      const { rows: [user] } = await pool.query('SELECT * FROM find_login($1)', [email]);
      if (!await verifyPassword(password, user?.password_hash ?? null)) throw new ApiError(401, 'unauthenticated', 'invalid_credentials', 'Email or password is incorrect.');
      const token = newToken();
      await pool.query('SELECT start_session($1,$2,$3)', [sha256(token), user.user_id, SESSION_HOURS]);
      req.cookies[COOKIE] = token;
      const who = await principal(req);
      reply.setCookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', path: '/', maxAge: SESSION_HOURS * 3600 });
      return withTenant(pool, who.tenantId, async tx => (await HANDLERS['GET /api/v1/session']!({ req, tx, who, access: await holdAccess(tx, who.userId, 'read'), id: '', correlationId: req.id })).body);
    },
    'POST /api/v1/invitations/accept': async req => {
      const { token, password } = req.body as z.infer<typeof AcceptInvitationBody>, hash = sha256(token);
      const { rows: [link] } = await pool.query('SELECT * FROM find_invitation($1)', [hash]);
      // Unknown, used, withdrawn and expired links all get the same answer, before any work is done for them.
      const refused = (reason: string) => new ApiError(403, 'forbidden', reason, reason === 'invitation_invalid' ? 'This invitation is not valid. Ask an admin for a new one.' : 'This invitation cannot be accepted right now. Try again later.');
      if (!link) throw refused('invitation_invalid');
      const passwordHash = await hashPassword(password);
      const verdict = await changes(link.tenant_id, () => withTenant(pool, link.tenant_id, async tx => {
        const { stopped } = await holdAccess(tx, link.user_id, 'change');
        const { rows: [f] } = await tx.query(`SELECT i.id, i.user_id AS "boundTo", m.status AS membership, extract(epoch FROM i.expires_at)::float8 AS "expiresAt",
          extract(epoch FROM now())::float8 AS now, i.used_at IS NOT NULL AS used, i.revoked_at IS NOT NULL AS revoked FROM invitation i JOIN membership m ON m.user_id = i.user_id WHERE i.id = $1`, [link.id]);
        const result = decide(await activePolicy(tx), { actorId: link.user_id, role: null, stopped }, 'membership.accept', f);
        const common = { tenantId: link.tenant_id, actorId: link.user_id, correlationId: req.id };
        await recordDecision(tx, { ...result, ...common, action: 'membership.accept', resourceId: link.id });
        if (!result.allow) return result;
        if (!(await tx.query('SELECT accept_invitation($1,$2) AS done', [hash, passwordHash])).rows[0].done) throw Error('An allowed invitation could not be accepted');
        await appendEvent(tx, { ...common, type: 'membership.accepted', initiativeId: null, runId: null, traceId: newTraceId(), actorType: 'user', causationId: null, data: { invitationId: link.id, policyVersion: result.policyVersion } });
        return result;
      }));
      if (!verdict.allow) throw refused(verdict.reasonCode);
      return { accepted: true };
    },
  };

  for (const spec of routes) {
    const name = `${spec.method} ${spec.path}`, open = publicHandlers[name], handler = handlers[name];
    if (!open === !handler || !!open !== !!spec.public) throw Error(`Contract and handlers disagree on ${name}`);
    app.route({ method: spec.method, url: spec.path, handler: async (req, reply) => {
      if (open) { validate(spec, req); return spec.response.parse(await open(req, reply)); }
      const who = await principal(req);
      validate(spec, req);
      if (name === 'POST /api/v1/runs') checkTask(tasks, req);
      const mode = lockMode(declared.get(name), spec.method);
      const run = () => withTenant(pool, who.tenantId, async tx => {
        // Sign-in was checked before this transaction. Access may have been removed or changed since, so it is read again here.
        const access = await holdAccess(tx, who.userId, mode);
        if (access.role !== who.role) throw new ApiError(401, 'unauthenticated', 'sign_in_required', 'Sign in to continue.');
        const c: Ctx = { req, tx, who, access, exclusive: mode === 'change', id: (req.params as { id?: string }).id ?? '', correlationId: req.id };
        const work = async () => {
          const r = await handler!(c);
          // Serialize dates, then enforce the published shape: extra columns are dropped, wrong ones fail loudly.
          return r.status < 400 ? { status: r.status, body: spec.response.parse(JSON.parse(JSON.stringify(r.body))) } : r;
        };
        return spec.idempotent ? once(c, name, work) : work();
      });
      // Someone who may not make a change is told so before they can wait for the lock or make others wait. It is checked again under the lock.
      const early = mode === 'change' && await withTenant(pool, who.tenantId, async tx => {
        const action = declared.get(name)!, access = await holdAccess(tx, who.userId, 'read'), c: Ctx = { req, tx, who, access, id: (req.params as { id?: string }).id ?? '', correlationId: req.id };
        const verdict = permits(await activePolicy(tx), { ...caller(c), action });
        if (verdict.allow || access.role !== who.role) return null;
        await recorded(c, action, c.id || null, verdict);
        return refuse(c, 403, 'forbidden', verdict.reasonCode);
      });
      // Reads wait for nothing, and a stop or a change to people has places of its own. Stopping and suspending a person go first.
      const result = early || await (mode === 'act' ? limited(who.tenantId, run) : mode === 'change' ? changes(who.tenantId, run, ['platform.stop', 'membership.suspend'].includes(declared.get(name)!)) : run());
      return reply.status(result.status).send(result.body);
    } });
  }

  // Work that begins by the clock. A person's access is read at that moment, as for a request; someone without access starts nothing.
  const start: Start = async (tx, { tenantId, userId }, body) => {
    const access = await holdAccess(tx, userId, 'act'), correlationId = randomUUID(), task = tasks.get(body.task), input = task?.input.safeParse(body.input);
    const c = { req: { body: { ...body, input: input?.data }, headers: {} } as unknown as FastifyRequest, tx, who: { userId, name: '', tenantId, tenantName: '', role: access?.role }, access, id: '', correlationId } as Ctx;
    if (!access?.role) return refuse(c, 401, 'unauthenticated', 'sign_in_required');
    if (!task || !input?.success) return refuse(c, 422, 'invalid', task ? 'invalid_input' : 'unknown_task');
    return startRun(tasks)(c);
  };
  let ticking: Promise<void> | undefined;
  app.decorate('tick', () => ticking ??= (async () => { try { for (const m of modules) await m.tick?.({ pool, start }); } finally { ticking = undefined; } })());

  if (open) {
    // Not part of the contract, and absent unless this server was started open: then both answer 404 like any unknown route.
    const people = async () => (await Promise.all(open.map(t => withTenant(pool, t.id, async tx => (await tx.query(`SELECT u.email, u.name, m.role FROM membership m JOIN app_user u ON u.id = m.user_id
      WHERE m.status = 'active' AND u.retired_at IS NULL ORDER BY array_position(ARRAY['sponsor','reviewer','operator','admin','auditor'], m.role), u.name`)).rows.map(p => ({ ...p, organization: t.name } as { email: string; name: string; role: string; organization: string })))))).flat();
    app.get('/api/v1/open/people', async () => ({ items: await people() }));
    app.post('/api/v1/open/session', async (req, reply) => {
      const email = String((req.body as { email?: unknown } | null)?.email ?? ''), { rows: [user] } = (await people()).some(p => p.email === email) ? await pool.query('SELECT * FROM find_login($1)', [email]) : { rows: [] };
      if (!user) throw new ApiError(404, 'not_found', 'not_found', 'No such person.');
      const token = newToken();
      await pool.query('SELECT start_session($1,$2,$3)', [sha256(token), user.user_id, SESSION_HOURS]);
      reply.setCookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', path: '/', maxAge: SESSION_HOURS * 3600 });
      return { ok: true };
    });
  }

  // The demo brings pages of its own, so that it and a platform started with npm start do not replace each other's.
  const web = process.env.PLATFORM_WEB ?? fileURLToPath(new URL('../../dist/web', import.meta.url));
  if (existsSync(web)) await app.register(fastifyStatic, { root: web });
  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api/') && !req.url.startsWith('/assets/') && existsSync(web)) return reply.sendFile('index.html');
    return reply.status(404).send({ error: { code: 'not_found', reason: 'unknown_route', message: 'No such route.', correlationId: req.id } });
  });
  return app;
}

function validate(spec: RouteSpec, req: FastifyRequest) {
  if (spec.path.includes(':id') && !IdParams.safeParse(req.params).success) throw new ApiError(422, 'invalid', 'invalid_id', 'The record ID is not valid.');
  if (hasNul(req.body) || hasNul(req.query)) throw new ApiError(422, 'invalid', 'invalid_body', 'The request contains a character that cannot be stored.');
  if (spec.query) {
    const query = spec.query.safeParse(req.query);
    if (!query.success) throw new ApiError(422, 'invalid', 'invalid_query', 'The query is not valid.');
    req.query = query.data;
  }
  if (!spec.body) return;
  const parsed = spec.body.safeParse(req.body);
  if (!parsed.success) throw new ApiError(422, 'invalid', 'invalid_body', parsed.error.issues.slice(0, 5).map(i => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
  req.body = parsed.data;
}
/** PostgreSQL cannot store a NUL character. Checked for every route so a module cannot forget. */
function hasNul(value: unknown) {
  const queue = [value]; // A list, not recursion, so deeply nested input cannot exhaust the stack.
  for (let v = queue.pop(); queue.length || v !== undefined; v = queue.pop()) {
    if (typeof v === 'string' && v.includes('\0')) return true;
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) queue.push(k, x);
  }
  return false;
}
function checkTask(tasks: Map<string, Task>, req: FastifyRequest) {
  const body = req.body as z.infer<typeof StartRunBody>, task = tasks.get(body.task);
  if (!task) throw new ApiError(422, 'invalid', 'unknown_task', 'No such task.');
  const input = task.input.safeParse(body.input);
  if (!input.success) throw new ApiError(422, 'invalid', 'invalid_input', 'The task input is not valid.');
  body.input = input.data;
}

declare module 'fastify' { interface FastifyInstance { /** Runs what is due now. One at a time: a call during another gets the same one. */ tick(): Promise<void> } }
