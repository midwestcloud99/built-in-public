// Prepares the demo: one fictional story through all seven modules. Every step is a request to the API by the person whose job it is, and the worker does the work.
// Nothing here writes to the database. Each step checks its own result, so the demo is either complete or not offered.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { TASKS } from '../../modules/agents/answers.ts';
import type { ChoicesT, TriageDetailT } from '../../modules/agents/contract.ts';
import type { BudgetT, ModelT } from '../../modules/ai-infrastructure/contract.ts';
import type { ContractT, ReleaseDetailT } from '../../modules/engineering/contract.ts';
import type { CaseT, OverviewT, ReviewReplyT } from '../../modules/executive/contract.ts';
import { AGENTS, IMPORT, MODELS, ORDINARY, OTHER_IDEAS, PLAN, PROBLEM, QUESTION, REASONS, RELEASE, RESTRICTED, TITLE, TYPED_RESULTS } from '../../fixtures/story.ts';
import { startingCase } from '../../modules/executive/scenario.ts';
import { readCorpus } from '../../modules/knowledge/corpus.ts';
import type { ApprovalsT } from '../../modules/governance/contract.ts';
import { ROOT, waitFor } from '../local.ts';
import { commitOf, run as out } from './commit.ts';

/** The files the people of the story hand in. The labels, questions and expected answers beside them are not for the demo. */
const FIXTURES = join(ROOT, 'docs/scenario/fixtures'), read = (file: 'intake-export.csv' | 'intake-export-drift.csv' | 'corpus.json') => readFileSync(join(FIXTURES, file), 'utf8');
const D = '/modules/data', K = '/modules/knowledge', A = '/modules/ai-infrastructure', T = '/modules/agents', N = '/modules/engineering', G = '/modules/governance', E = '/modules/executive';
type Who = 'sponsor' | 'reviewer' | 'operator' | 'admin' | 'second';
const SECOND = 'taylor.quinn@northline.example';

type Attempt = { runId: string; attempt: number; status: string; reason: string | null; fallbackFor: string | null };
/** The attempts of one run, first to last. By their number, because the API sorts by time and a computer's clock can step back in between. */
export const attempts = (calls: Attempt[], runId: string) => calls.filter(c => c.runId === runId).sort((a, b) => a.attempt - b.attempt);

export async function tell({ base, password, dir, say = console.log }: { base: string; password: string; /** For a trial build, removed at once. */ dir: string; say?: (line: string) => void }) {
  // No connection is kept open: the API waits for those that were busy when it is told to stop, for over a minute.
  const cookies = new Map<Who, string>(), headers = { 'content-type': 'application/json', origin: base, connection: 'close' };
  const send = async (cookie: string, method: 'GET' | 'POST', path: string, body: unknown = {}) => {
    const r = await fetch(`${base}/api/v1${path}`, { method, headers: { ...headers, cookie, ...(method === 'POST' ? { 'idempotency-key': randomUUID() } : {}) }, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json() as any, cookie: r.headers.get('set-cookie')?.split(';')[0] ?? '' };
  };
  const signIn = async (who: Who, email: string) => { const r = await send('', 'POST', '/session', { email, password }); assert.equal(r.status, 200, `${email} could not sign in`); cookies.set(who, r.cookie); };
  const get = async <R = any>(who: Who, path: string) => { const r = await send(cookies.get(who)!, 'GET', path); assert.equal(r.status, 200, `${path}: ${r.body.error?.reason}`); return r.body as R; };
  const post = async <R = any>(who: Who, path: string, body?: unknown) => { const r = await send(cookies.get(who)!, 'POST', path, body); assert.ok(r.status < 300, `${path}: ${r.status} ${r.body.error?.reason}`); return r.body as R; };
  /** A step that has to be refused, for this reason. */
  const refused = async (who: Who, path: string, reason: string, body?: unknown) => { const r = await send(cookies.get(who)!, 'POST', path, body); assert.deepEqual([r.status >= 400, r.body.error?.reason], [true, reason], path); };
  let n = 0; const step = (what: string) => say(`  ${++n} of 9  ${what}`);
  for (const role of ['sponsor', 'reviewer', 'operator', 'admin'] as const) await signIn(role, `${role}@northline.example`);

  step('An idea is proposed, and nobody can approve their own');
  // The other ideas come first, so that the story's own is the newest and stands at the top of every list.
  for (const { owner, ...other } of OTHER_IDEAS) await post('sponsor', '/initiatives', { ...other, ownerId: (await get(owner, '/session')).userId });
  const idea: string = (await post('sponsor', '/initiatives', { title: TITLE, problem: PROBLEM, ...PLAN })).id;
  await refused('sponsor', `/initiatives/${idea}/approve`, 'separation_of_duties'); await post('reviewer', `/initiatives/${idea}/approve`);

  step('A messy export is imported, and a changed one is held');
  const first = await post('operator', `${D}/imports`, { fileName: 'intake-export.csv', csv: read('intake-export.csv') }); assert.deepEqual({ rows: first.rows, accepted: first.accepted, duplicates: first.duplicates, quarantined: first.quarantined }, IMPORT);
  assert.equal((await post('operator', `${D}/imports`, { fileName: 'intake-export-drift.csv', csv: read('intake-export-drift.csv') })).status, 'held');

  step('Procedures are loaded with their access lists');
  await post('reviewer', `${K}/documents`, { source: 'corpus.json', documents: readCorpus(read('corpus.json')).filter(d => d.organization === 'northline') });
  const ask = (who: Who) => get(who, `${K}/answer?q=${encodeURIComponent(QUESTION)}`);
  assert.equal((await ask('reviewer')).passages.length, 1, 'one quote, so that nobody has to look for the right one'); assert.equal((await ask('operator')).answered, false);

  step('Models are approved, a budget is set, and a request that gets no answer uses the fallback');
  await post<BudgetT>('sponsor', `${A}/budget`, { monthlyMicros: 5_000_000, requestsPerMinute: 60, expectedVersion: 0 });
  const model = async (spec: object, fallbackId: string | null = null) => {
    const m = await post<ModelT>('operator', `${A}/models`, { ...spec, fallbackId });
    await post('reviewer', `${A}/models/${m.id}/approve`); return m.id;
  };
  const spare = await model(MODELS.spare), slow = await model(MODELS.slow, spare); await model(MODELS.queue);
  const { cases } = await get<ChoicesT>('operator', `${T}/choices`), imported = await get('operator', `${D}/cases`), caseId = (reference: string): string => imported.items.find((c: { reference: string }) => c.reference === reference)?.id ?? assert.fail(`${reference} is missing`);
  assert.ok(cases.length > 0);
  const ended = (id: string) => waitFor(`run ${id} to end`, async () => { const r = await get('operator', `/runs/${id}`); return ['completed', 'failed', 'denied', 'cancelled'].includes(r.status) && r; }, 60_000);
  const run = async (task: string, input: object): Promise<string> => (await post('operator', '/runs', { initiativeId: idea, task, input })).id;
  const request = async (modelId: string, reference: string) => { const id = await run('ai-infrastructure.test_request', { modelId, caseId: caseId(reference) }); await ended(id); return attempts((await get('operator', `${A}/calls`)).items, id); };
  const late = await request(slow, ORDINARY); assert.deepEqual([late[0]!.reason, late.at(-1)!.status, !!late.at(-1)!.fallbackFor], ['provider_timeout', 'answered', true]);
  assert.deepEqual((await request(spare, RESTRICTED)).map(c => [c.status, c.reason]), [['refused', 'classification_exceeds_grant']]);

  step('An agent is switched on with typed-in test results, and the case for a trial of it is approved');
  const agent = async (made: { name: string; spec: object }) => {
    const { id }: { id: string } = await post('operator', `${G}/agents`, made), tested: { id: string } = await post('operator', `${G}/agent-versions/${id}/evaluations`, TYPED_RESULTS); return { id, evaluationId: tested.id };
  };
  const triage = await agent(AGENTS.triage); await post('reviewer', `${G}/agent-versions/${triage.id}/activate`, { evaluationId: triage.evaluationId, replaces: null });
  const { baseline } = await get<OverviewT>('sponsor', `${E}/overview`), start = startingCase('Morgan Reyes');
  const funded = await post<CaseT>('sponsor', `${E}/cases`, { initiativeId: idea, baseline: baseline.hash, after: null, content: { ...start, options: start.options.map(o => o.kind === 'ai_assisted' ? { ...o, uses: triage.id } : o) } });
  await post('reviewer', `${E}/cases/${funded.id}/approval`, { seen: funded.seen, approve: true, reason: REASONS.funding });

  step('The agent sorts a case, waits for a person, and records once');
  const until = (id: string, status: string) => waitFor(`the agent to be ${status}`, async () => { const r = await get<TriageDetailT>('operator', `${T}/runs/${id}`); return r.status === status && r; }, 60_000);
  const sorted = await run(TASKS.agent, { caseId: caseId(ORDINARY), agentVersionId: triage.id }), waits = await until(sorted, 'waiting');
  const change = (await get<ApprovalsT>('reviewer', `${G}/approvals`)).waiting!.find(a => a.id === waits.approval!.id)!;
  await post('reviewer', `${G}/approvals/${change.id}/decide`, { approve: true, reason: REASONS.queue, payloadHash: change.payloadHash });
  await until(sorted, 'completed'); assert.equal((await get('operator', `/runs/${sorted}`)).receipts.length, 1);
  const kept = await run(TASKS.agent, { caseId: caseId(RESTRICTED), agentVersionId: triage.id }), person = await until(kept, 'completed'); assert.deepEqual([person.answer?.outcome, person.calls.length, person.receipt], ['person', 0, null]);

  step('A riskier agent is blocked until two people agree, then everything is stopped and resumed');
  const risky = await agent(AGENTS.security), activate = `${G}/agent-versions/${risky.id}/activate`, body = { evaluationId: risky.evaluationId, replaces: null };
  await refused('reviewer', activate, 'risk_approval_required', body); await post('reviewer', `${G}/agent-versions/${risky.id}/risk-approval`, { evaluationId: risky.evaluationId }); await refused('reviewer', activate, 'separation_of_duties', body);
  const token = randomBytes(32).toString('base64url'); await post('admin', `${G}/invitations`, { email: SECOND, name: 'Taylor Quinn', role: 'reviewer', tokenHash: createHash('sha256').update(token).digest('hex') });
  assert.equal((await send('', 'POST', '/invitations/accept', { token, password })).status, 200); await signIn('second', SECOND); await post('second', activate, body);
  await post('admin', `${G}/stop`, { reason: REASONS.stop }); await refused('operator', '/runs', 'platform_stopped', { initiativeId: idea }); await refused('admin', `${G}/resume`, 'separation_of_duties');
  await post('reviewer', `${G}/resume`); assert.equal((await ended(await run('case_intake', {}))).status, 'completed');

  step('A release is checked, and approved if its checks pass. It deploys nothing');
  const released = await release();

  step('The sponsor asks to scale the agent and is refused, because its results are missing');
  const { review, seen } = await get<ReviewReplyT>('sponsor', `${E}/cases/${funded.id}/review`); assert.notEqual(review.answers.scale.support, 'supported'); assert.equal(review.tests.conventional_automation?.passed, false); assert.equal(review.tests.ai_assisted, null);
  await refused('sponsor', `${E}/cases/${funded.id}/decision`, review.answers.scale.support, { seen, decision: 'scale', reason: REASONS.scale });
  return { initiative: idea, investment: funded.id, sorted, kept, released };

  /** The commit is the one in this folder, and each result is of a check that runs here and now. */
  async function release(): Promise<string | null> {
    const { NODE_TEST_CONTEXT: _, ...env } = process.env; // Inside a test, node would otherwise skip the tests started here.
    const commit = await commitOf(ROOT), changed = await out('git', ['status', '--porcelain', '--', '.'], ROOT);
    if (!commit) { say('           Left out: this copy has no git history of its own, so there is no commit to name.'); return null; }
    const build = join(dir, 'build/trial'), bin = (name: string) => join(ROOT, 'node_modules/.bin', name), CHECKED = 'tests/policy.test.ts';
    const [types, built, tests] = [await out(bin('tsc'), ['--noEmit'], ROOT, env), await out(bin('vite'), ['build', 'apps/web', '--outDir', build, '--emptyOutDir', '--bypass-lock'], ROOT, env), await out(process.execPath, ['--import', 'tsx', '--test', '--test-reporter=tap', CHECKED], ROOT, env)];
    rmSync(build, { recursive: true, force: true });
    const count = (name: string) => Number(new RegExp(`^# ${name} (\\d+)$`, 'm').exec(tests.text)?.[1] ?? 0), counts = { passed: count('pass'), failed: count('fail'), skipped: count('skipped') };
    const [running] = (await get<{ items: ContractT[] }>('operator', `${N}/contracts`)).items, note = `Run on this computer while the demo was prepared.${changed.ok && !changed.text ? '' : ' This folder had changes that are not in the commit.'}`;
    const { id } = await post('operator', `${N}/releases`, { commit, contractHash: running!.hash, summary: RELEASE, breakingStatement: null }), report = (kind: string, ok: boolean, command: string, more: object = {}) => post('operator', `${N}/releases/${id}/evidence`, { kind, outcome: ok ? 'passed' : 'failed', counts: null, command, note, ...more });
    await report('typecheck', types.ok, 'npx tsc --noEmit'); await report('build', built.ok, 'npx vite build apps/web'); await report('tests', tests.ok && counts.passed > 0 && !counts.failed, `node --import tsx --test ${CHECKED}`, { counts, note: `${note} Only the access rules were tested, not the whole suite.` });
    const d = await get<ReleaseDetailT>('reviewer', `${N}/releases/${id}`);
    const failed = d.evidence.filter(e => e.outcome === 'failed').map(e => e.kind); if (failed.length) { say(`           Failed here: ${failed.join(', ')}. So nobody approves the release, and it stays proposed.`); return id; }
    await post('reviewer', `${N}/releases/${id}/approve`, { seen: d.seen, evidenceIds: d.evidence.map(e => e.id), acceptBreaking: false });
    return id;
  }
}
