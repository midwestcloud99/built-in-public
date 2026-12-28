// For the tests and the evaluation: the real API, worker and database with the simulated provider, and what they need before a case can be sorted.
import assert from 'node:assert/strict';
import { runWorker } from '../../apps/worker/worker.ts';
import { HARBOR, NORTHLINE } from '../../fixtures/seed.ts';
import { collectTasks } from '../../packages/module-kit/index.ts';
import { waitFor } from '../../scripts/local.ts';
import { openTestApi } from '../../tests/support.ts';
import { startDouble } from '../ai-infrastructure/double.ts';
import { FIELDS, STANDARD } from '../data/fields.ts';
import { readCorpus } from '../knowledge/corpus.ts';
import { readFileSync } from 'node:fs';
import { TASKS, TOOLS } from './answers.ts';
import type { TriageDetailT } from './contract.ts';
import { createModule } from './index.ts';

export const G = '/modules/governance', M = '/modules/ai-infrastructure', T = '/modules/agents', DOLLAR = 1_000_000;
const CORPUS = readCorpus(readFileSync(new URL('../../docs/scenario/fixtures/corpus.json', import.meta.url), 'utf8'));
const MODEL = { provider: 'simulated-a', location: 'hosted', maxClassification: 'internal', maxInputTokens: 20_000, maxOutputTokens: 300, timeoutMs: 1000, inputPrice: 3 * DOLLAR, outputPrice: 15 * DOLLAR, fallbackId: null as string | null };
const SPEC = { purpose: 'Suggests a queue for one service case', instructions: 'You sort service cases for a help desk.', riskTier: 'R2', models: [] as string[], tools: Object.values(TOOLS) as string[], maxClassification: 'internal', budgetCents: 100, memoryDays: 0, stopConditions: 'One model request, five minutes.', suite: { name: 'Limits', criticalCases: 1, qualityCases: 1, qualityNeeded: 1 } };

/** The two parts it opens can be replaced, for the test of what happens when one fails. */
export async function openBench({ api = openTestApi, provider = startDouble } = {}) {
  const t = await api(); let double: Awaited<ReturnType<typeof startDouble>> | undefined;
  const close = async () => { await double?.close(); await t.close(); };
  // The caller has nothing to close until this returns, so a failure before that is cleaned up here.
  try { double = await provider({ record: true }); return await furnish(t, double, close); } catch (e) { await close(); throw e; }
}
async function furnish(t: Awaited<ReturnType<typeof openTestApi>>, double: Awaited<ReturnType<typeof startDouble>>, close: () => Promise<void>) {
  const module = createModule(double.origin), roles = ['admin', 'sponsor', 'reviewer', 'operator', 'auditor'], orgs = [NORTHLINE, HARBOR];
  const cookies = Object.fromEntries(await Promise.all(orgs.flatMap(o => roles.map(async r => [`${o === HARBOR ? 'harbor ' : ''}${r}`, await t.as(r, o)] as const)))) as Record<string, string>;
  let n = 0;
  const sql = async <R = any>(text: string, values: unknown[] = []) => (await t.owner.query(text, values)).rows as R[];
  const post = async (by: string, url: string, body?: object, want = 200) => { const r = await t.call(cookies[by]!, 'POST', url, body); assert.equal(r.status, want, `${url}: ${r.reason}`); return r.body; };
  const who = (org: string, role: string) => org === 'harborview' ? `harbor ${role}` : role;
  const bench = {
    t, double, module, cookies, sql, post, ideas: {} as Record<string, string>,
    /** Procedures, a budget and an approved initiative for both organizations. */
    prepare: async () => {
      for (const org of ['northline', 'harborview']) {
        await post(who(org, 'reviewer'), '/modules/knowledge/documents', { source: 'corpus.json', documents: CORPUS.filter(d => d.organization === org) });
        await post(who(org, 'sponsor'), `${M}/budget`, { monthlyMicros: 1000 * DOLLAR, requestsPerMinute: 1000, expectedVersion: 0 });
        const idea = await post(who(org, 'sponsor'), '/initiatives', { title: 'Sort new cases', problem: 'New cases wait for someone to choose a queue.' }, 201);
        await post(who(org, 'reviewer'), `/initiatives/${idea.id}/approve`); bench.ideas[org] = idea.id;
      }
    },
    cases: async (texts: { text: string; restricted?: boolean }[], org = 'northline') => {
      const rows = texts.map(({ text, restricted }) => ({ ...STANDARD, reference: `T-${1000 + ++n}`, organization: org, opened_at: '2026-12-01T08:00:00Z', first_assigned_at: '2026-12-01T08:30:00Z', reassignments: '1', triage_minutes: '5', classification: restricted ? 'restricted' : 'internal', summary: `"${text.replaceAll('"', '""')}"` }));
      const done = await post(who(org, 'operator'), '/modules/data/imports', { fileName: 'cases.csv', csv: [FIELDS.join(','), ...rows.map(r => FIELDS.map(f => (r as any)[f]).join(','))].join('\n') }, 201);
      assert.equal(done.accepted, texts.length);
      const ids = await sql('SELECT id, reference FROM service_case WHERE reference = ANY($1)', [rows.map(r => r.reference)]);
      return rows.map(r => ids.find(i => i.reference === r.reference)!.id as string);
    },
    model: async (name: string, over: Partial<typeof MODEL> & { version?: string } = {}, org = 'northline') => {
      const version = over.version ?? `v${++n}`, made = await post(who(org, 'operator'), `${M}/models`, { ...MODEL, name, ...over, version }, 201);
      await post(who(org, 'reviewer'), `${M}/models/${made.id}/approve`);
      return { id: made.id as string, grant: `${over.provider ?? MODEL.provider}.${name}.${version}` };
    },
    /** An active version, written by the sponsor and activated by the reviewer. With `agentId`, a new version of that agent. */
    agent: async (models: string[], over: object = {}, org = 'northline', agentId?: string) => {
      const spec = { ...SPEC, models, ...over }, made = await post(who(org, 'sponsor'), agentId ? `${G}/agents/${agentId}/versions` : `${G}/agents`, agentId ? { spec } : { name: `triage-${++n}`, spec }, 201);
      const before = agentId ? (await sql("SELECT id FROM agent_version WHERE agent_id = $1 AND status = 'active'", [agentId]))[0]?.id : null;
      const e = await post(who(org, 'sponsor'), `${G}/agent-versions/${made.id}/evaluations`, { criticalPassed: 1, qualityPassed: 1, limitations: 'Scripted answers only.', evidence: 'modules/agents tests' }, 201);
      await post(who(org, 'reviewer'), `${G}/agent-versions/${made.id}/activate`, { evaluationId: e.id, replaces: before ?? null });
      return made as { agentId: string; id: string };
    },
    start: async (caseId: string, agentVersionId?: string, by = 'operator') =>
      (await post(by, '/runs', { initiativeId: bench.ideas[by.startsWith('harbor') ? 'harborview' : 'northline'], task: agentVersionId ? TASKS.agent : TASKS.rules, input: agentVersionId ? { caseId, agentVersionId } : { caseId } }, 202)).id as string,
    work: (count = 1) => { const stop = new AbortController(), done = Array.from({ length: count }, () => runWorker(t.workerPool, collectTasks([module]), { signal: stop.signal, leaseMs: 60_000 })); return async () => { stop.abort(); await Promise.all(done); }; },
    during: async <R>(run: () => Promise<R>, count = 1) => { const stop = bench.work(count); try { return await run(); } finally { await stop(); } },
    state: async (run: string) => (await sql('SELECT status, reason_code AS reason, (SELECT count(*)::int FROM effect_receipt WHERE run_id = r.id) AS receipts FROM run r WHERE id = $1', [run]))[0] as { status: string; reason: string | null; receipts: number },
    /** Until the run waits for a person or has ended. */
    settled: (run: string) => waitFor(`run ${run}`, async () => !['queued', 'running'].includes((await bench.state(run)).status), 60_000),
    ended: (run: string) => waitFor(`run ${run} to end`, async () => !['queued', 'running', 'waiting'].includes((await bench.state(run)).status), 60_000),
    /** Starts a run and works until it waits or ends. */
    go: async (caseId: string, agentVersionId?: string) => { const run = await bench.start(caseId, agentVersionId); await bench.during(() => bench.settled(run)); return run; },
    decide: async (run: string, approve = true, by = 'reviewer') => { const [a] = await sql('SELECT id, payload_hash AS hash FROM approval WHERE run_id = $1', [run]); return t.call(cookies[by]!, 'POST', `${G}/approvals/${a.id}/decide`, { approve, reason: 'Read the case', payloadHash: a.hash }); },
    detail: async (run: string, by = 'operator') => { const r = await t.call(cookies[by]!, 'GET', `${T}/runs/${run}`); assert.equal(r.status, 200, r.reason); return r.body as TriageDetailT; },
    queueOf: async (caseId: string) => (await sql('SELECT category FROM service_case WHERE id = $1', [caseId]))[0]!.category as string,
    close,
  };
  return bench;
}
