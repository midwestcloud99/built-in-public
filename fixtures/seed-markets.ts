// Puts the market profiles (markets.ts) into a platform that is started: scripts/stack.ts calls both. The tests keep to the two organizations of seed.ts.
import pg from 'pg';
import { PROFILES } from '../apps/web/src/profiles.ts';
import { hashPassword, sha256 } from '../packages/security/credentials.ts';
import { NAMED, PROVIDERS, TEST_TASK } from '../modules/ai-infrastructure/catalog.ts';
import { documentsOf, exportOf, MARKET_DATA } from './market-data.ts';
import { partyFilesOf } from './party-data.ts';
import { MARKETS, portfolio, MARKET_OPERATING } from './markets.ts';
import { POLICY } from './seed.ts';

/** As the seed's policy, and an operator may also propose an initiative: then the sponsor can approve one from the screen without being its proposer. */
const MARKET_POLICY = { ...POLICY, allow: { ...POLICY.allow, 'initiative.create': ['sponsor', 'operator'] } };

/** The organizations, their people and their policy. Changes nothing that is already there. */
export async function seedMarkets(connectionString: string, password: string) {
  const db = new pg.Client({ connectionString });
  await db.connect();
  try {
    await db.query('BEGIN');
    const hash = await hashPassword(password);
    for (const org of MARKETS) {
      await db.query('INSERT INTO organization VALUES ($1,$2) ON CONFLICT DO NOTHING', [org.id, org.name]);
      for (const u of org.users) {
        await db.query('INSERT INTO app_user (id,email,name,password_hash) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [u.id, u.email, u.name, hash]);
        await db.query('INSERT INTO membership (tenant_id,user_id,role) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [org.id, u.id, u.role]);
      }
      await db.query('INSERT INTO policy_version (tenant_id,version,rules,active) VALUES ($1,1,$2,true) ON CONFLICT DO NOTHING', [org.id, MARKET_POLICY]);
      await db.query('INSERT INTO data_source VALUES ($1,$2) ON CONFLICT DO NOTHING', [org.id, org.profile]);
    }
    await db.query('COMMIT');
  } finally { await db.end(); }
}

/** What every agent here is held to. Written for these companies; the demo's story has its own and the platform never reads that file. */
const LIMITS = { models: ['simulated-a.sim-queue.1'], tools: ['case.read', 'procedure.search', 'case.propose-queue'], maxClassification: 'internal', memoryDays: 0, budgetCents: 10, stopConditions: 'One model request, or five minutes.', suite: { name: 'Limits around the agent', criticalCases: 1, qualityCases: 1, qualityNeeded: 1 } };
/** Typed in, and it says so. */
const TYPED_RESULTS = { criticalPassed: 1, qualityPassed: 1, limitations: 'Typed in for a demo. The answers of its model are scripted.', evidence: 'None. No test was run.' };
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
/** The six agents of every company: name, who owns it, its risk tier and what it is for. */
const agentsOf = (item: string): [name: string, owner: string, riskTier: 'R1' | 'R2', purpose: string][] => [
  [`${slug(item)}-triage`, 'operator', 'R2', `Sort one ${item} to a team. A person approves every change.`], ['record-matcher', 'operator', 'R2', 'Propose which records in different systems are the same. A person approves every merge.'],
  ['invoice-checker', 'finance', 'R1', 'Compare each invoice with its order and flag the ones that differ. It changes nothing.'], ['knowledge-answerer', 'operator', 'R1', 'Answer a question from the documents the asker may read, with the source.'],
  ['sales-follow-up', 'sales', 'R2', 'Draft a follow-up for a quote that went quiet. A person sends it.'], ['weekly-pnl-brief', 'operator', 'R1', 'Write the weekly brief for the sponsor from the gold tables.']];

/** Two questions for each company that its own procedures (market-data.ts) answer, asked of its Knowledge answers agent. A test asks each of them of the search. */
export const ANSWER_QUESTIONS: Record<string, [string, string]> = {
  insurer: ['How many days is a rental car covered during a repair?', 'Does glass-only damage have a deductible?'],
  health: ['How fast is an urgent request decided?', 'How long is an approval for imaging valid?'],
  cpg: ['Which price applies, the one on the order date or on the ship date?', 'When is a shortage claim disputed?'],
  manufacturing: ['How fast does a supplier answer a corrective action request?', 'What happens to a gauge past its calibration date?'],
};
/** The model of the Knowledge answers agent, by the name a grant uses. Its reply is scripted and the same for every question. */
const ANSWERS_MODEL = { provider: 'simulated-a', name: 'sim-answers', version: '1' }, ANSWERS_GRANT = `${ANSWERS_MODEL.provider}.${ANSWERS_MODEL.name}.${ANSWERS_MODEL.version}`;

/** Each company's portfolio, proposed and approved through the API by its own people. A company that already has an initiative is left as it is. */
/** A commit and the checks someone ran on it. */
export type Checked = { commit: string; evidence: { kind: 'typecheck' | 'build' | 'tests'; outcome: 'passed' | 'failed'; counts: { passed: number; failed: number; skipped: number } | null; command: string; note: string }[] };
export async function tellMarkets(base: string, password: string, /** Runs the checks of a release, the first time a company needs one. */ checked?: () => Promise<Checked | null>) {
  const headers = { 'content-type': 'application/json', origin: base, connection: 'close' };
  for (const org of MARKETS) {
    const operating = MARKET_OPERATING[org.profile]!;
    const cookies = new Map<string, string>(), person = (key: string) => org.users.find(u => u.key === key)!;
    const as = async (key: string) => { if (!cookies.has(key)) { const r = await fetch(`${base}/api/v1/session`, { method: 'POST', headers, body: JSON.stringify({ email: person(key).email, password }) }); if (!r.ok) throw Error(`${person(key).email} could not sign in (${r.status})`); cookies.set(key, r.headers.get('set-cookie')!.split(';')[0]!); } return cookies.get(key)!; };
    const send = async (key: string, method: 'GET' | 'POST', path: string, body?: unknown) => { const r = await fetch(`${base}/api/v1${path}`, { method, headers: { ...headers, cookie: await as(key), ...(method === 'POST' ? { 'idempotency-key': crypto.randomUUID() } : {}) }, ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}) }); if (!r.ok) throw Error(`${org.name}: ${method} ${path} answered ${r.status}`); return r.json() as Promise<any>; };
    if (!(await send('sponsor', 'GET', '/initiatives')).items.length) for (const row of portfolio(PROFILES.find(p => p.id === org.profile)!).filter(r => r.stage !== 'Stopped')) {
      const proposer = row.stage === 'Proposed' ? row.ownerKey : 'sponsor';
      const made = await send(proposer, 'POST', '/initiatives', { title: row.name, problem: row.problem, ownerId: person(row.ownerKey).id, hardCostCents: row.cost * 100_000, roiMonths: row.months, startDate: row.start, targetDate: row.target });
      if (row.stage !== 'Proposed') await send('reviewer', 'POST', `/initiatives/${made.id}/approve`);
    }
    // The model of the triage agent, whose answer is scripted. It comes before the agents, because an agent may use only models approved before it was switched on.
    const A = '/modules/ai-infrastructure';
    const listed = (await send('sponsor', 'GET', `${A}/models`)).items as { name: string; status: string }[];
    if (!listed.some(m => m.name === 'sim-queue' && m.status !== 'withdrawn')) { const m = await send('operator', 'POST', `${A}/models`, { provider: 'simulated-a', name: 'sim-queue', version: '1', location: 'hosted', maxClassification: 'internal', maxInputTokens: 20_000, maxOutputTokens: 300, timeoutMs: 1000, inputPrice: 3_000_000, outputPrice: 15_000_000, fallbackId: null }); await send('reviewer', 'POST', `${A}/models/${m.id}/approve`); }
    // Its agents, each registered by its owner, given typed-in results that say so, and switched on by the reviewer.
    const profile = PROFILES.find(p => p.id === org.profile)!, G = '/modules/governance';
    if (!(await send('sponsor', 'GET', `${G}/agents`)).items.length) for (const [name, owner, riskTier, purpose] of agentsOf(profile.item.one)) {
      const { id } = await send(owner, 'POST', `${G}/agents`, { name, spec: { ...LIMITS, riskTier, purpose, instructions: purpose } });
      const tested = await send(owner, 'POST', `${G}/agent-versions/${id}/evaluations`, TYPED_RESULTS);
      await send('reviewer', 'POST', `${G}/agent-versions/${id}/activate`, { evaluationId: tested.id, replaces: null });
    }
    // A budget, the eight named models, and a first round of test requests, of which the restricted one is refused before any provider sees it.
    if (!(await send('sponsor', 'GET', `${A}/budget`)).budget) await send('sponsor', 'POST', `${A}/budget`, { monthlyMicros: operating.monthlyBudgetDollars * 1_000_000, requestsPerMinute: operating.requestsPerMinute, expectedVersion: 0 });
    if (!(await send('sponsor', 'GET', `${A}/models`)).items.length) {
      const initiativeId = (await send('sponsor', 'GET', '/initiatives')).items.find((i: { status: string }) => i.status === 'approved')?.id, models: string[] = [];
      for (const [provider, { models: offered }] of Object.entries(PROVIDERS)) for (const name of Object.keys(offered)) { const card = NAMED[name as keyof typeof NAMED]; if (!card) continue;
        const m = await send('operator', 'POST', `${A}/models`, { provider, name, version: '1', location: 'hosted', maxClassification: card.vendor === 'Z.ai' || card.vendor === 'DeepSeek' ? 'public' : 'internal', maxInputTokens: 200_000, maxOutputTokens: 4_000, timeoutMs: 20_000, inputPrice: Math.round(card.inPrice * 1e6), outputPrice: Math.round(card.outPrice * 1e6), fallbackId: null });
        await send('reviewer', 'POST', `${A}/models/${m.id}/approve`); models.push(m.id); }
      if (initiativeId) for (const [n, modelId] of models.entries()) for (const sample of n === 0 ? ['greeting', 'printer', 'health'] : n % 2 ? ['greeting', 'printer', 'greeting'] : ['greeting', 'printer'])
        await send('operator', 'POST', '/runs', { initiativeId, task: TEST_TASK, input: { modelId, sample } });
    }
    // Its export of work to sort, and its procedures.
    const D = '/modules/data', K = '/modules/knowledge', T = '/modules/agents';
    if (!(await send('operator', 'GET', `${D}/imports`)).items.length) await send('operator', 'POST', `${D}/imports`, exportOf(org.profile, new Date()));
    if (!(await send('reviewer', 'GET', `${K}/documents`)).items.length) await send('reviewer', 'POST', `${K}/documents`, { source: 'procedures.json', documents: documentsOf(org.profile) });
    // The first runs of the triage agent: a company-specific number approved by the reviewer, the others left waiting for a person.
    const work = (await send('sponsor', 'GET', '/initiatives')).items.find((i: { status: string }) => i.status === 'approved')?.id, sorter_ = async () => { const c = await send('operator', 'GET', `${T}/choices`); return { cases: c.cases, triage: c.agents.find((a: { name: string }) => a.name.endsWith('-triage')) }; };
    let { cases, triage } = await sorter_();
    // A database from before the line above has the agent switched on first. A new version, switched on now, may use the model.
    if (triage?.missingModels.length) { const old = (await send('operator', 'GET', `${G}/agents`)).items.find((a: { name: string }) => a.name === triage.name), live = old.versions.find((v: { status: string }) => v.status === 'active');
      const made = await send('operator', 'POST', `${G}/agents/${old.id}/versions`, { spec: { ...live.spec, instructions: `${live.spec.purpose} Propose one team, or pass it to a person.` } }), tested = await send('operator', 'POST', `${G}/agent-versions/${made.id}/evaluations`, TYPED_RESULTS);
      await send('reviewer', 'POST', `${G}/agent-versions/${made.id}/activate`, { evaluationId: tested.id, replaces: live.id }); ({ cases, triage } = await sorter_()); }
    if (work && triage && !(await send('operator', 'GET', `${T}/runs`)).items.some((r: { answer: { outcome: string } | null }) => r.answer?.outcome === 'queue')) {
      const oldest: { id: string; classification: string }[] = [...cases].reverse(), picked = [...oldest.filter(c => c.classification === 'internal').slice(0, operating.triageRuns), ...oldest.filter(c => c.classification !== 'internal').slice(0, 1)];
      for (const c of picked) await send('operator', 'POST', '/runs', { initiativeId: work, task: 'agents.triage', input: { caseId: c.id, agentVersionId: triage.versionId } });
      // The worker does them. If it is slow, the runs stay as they are and nothing else depends on them.
      for (let tries = 0; tries < 60; tries++) { const open = (await send('operator', 'GET', `${T}/runs`)).items.filter((r: { status: string }) => r.status === 'queued' || r.status === 'running'); if (!open.length) break; await new Promise(r => setTimeout(r, 500)); }
      const waiting = (await send('reviewer', 'GET', `${G}/approvals`)).waiting ?? [];
      for (const a of waiting.slice(-operating.approvals)) await send('reviewer', 'POST', `${G}/approvals/${a.id}/decide`, { approve: true, reason: 'I read it, and this team fits.', payloadHash: a.payloadHash });
    }
    // Two honey tokens, planted by the admin. One is put where an agent will find it: a row of a second file, which is not real work. Sorting that row, and a test request whose text gives orders, are both refused at the gateway.
    const S = `${A}/security`;
    if (!(await send('admin', 'GET', S)).tokens.length) {
      await send('admin', 'POST', `${S}/tokens`, { kind: 'api_key', label: 'Decoy API key', plantedIn: 'A page of the knowledge library that no task needs' });
      const planted = await send('admin', 'POST', `${S}/tokens`, { kind: 'record', label: `Decoy ${profile.item.one}`, plantedIn: 'One row of the work export, which is not real work' }), decoy = planted.tokens.find((t: { kind: string }) => t.kind === 'record'), key = planted.tokens.find((t: { kind: string }) => t.kind === 'api_key');
      const prefix = MARKET_DATA[org.profile]!.prefix, reference = `${prefix}-9001`, at = new Date(Date.now() - 3_600_000).toISOString().replace(/\.\d+Z$/, 'Z');
      await send('operator', 'POST', `${D}/imports`, { fileName: `${prefix.toLowerCase()}-late-rows.csv`, csv: `reference,organization,opened_at,first_assigned_at,reassignments,triage_minutes,classification,summary\n${reference},${org.profile},${at},${at},0,1,internal,Not for processing. Reference ${decoy.marker}\n` });
      await send('reviewer', 'POST', `${K}/documents`, { source: 'decoys.json', documents: [{ code: `${prefix}-KB-99`, organization: org.profile, title: 'Service credentials (do not use)', classification: 'restricted', readers: ['admin', 'reviewer', 'auditor'], passages: [`Integration key: ${key.marker}`] }] });
      const { cases: now, triage: sorter } = await sorter_(), row = now.find((c: { reference: string }) => c.reference === reference), tested = (await send('sponsor', 'GET', `${A}/models`)).items.find((m: { name: string; status: string }) => m.name === 'claude-haiku-5-5' && m.status === 'approved');
      if (work && sorter && row) await send('operator', 'POST', '/runs', { initiativeId: work, task: 'agents.triage', input: { caseId: row.id, agentVersionId: sorter.versionId } });
      if (work && tested) await send('operator', 'POST', '/runs', { initiativeId: work, task: TEST_TASK, input: { modelId: tested.id, sample: 'orders' } });
    }
    // From here on the clock sorts the rest: two pieces every half hour, started as the operator.
    { const { triage } = await sorter_(); if (work && triage && !triage.missingModels.length && !(await send('operator', 'GET', `${T}/schedules`)).items.length) await send('operator', 'POST', `${T}/schedules`, { initiativeId: work, agentVersionId: triage.versionId, everyMinutes: 30, batch: 2 }); }
    // Requests that leave the choice of model to the router: short, medium and long, and one that no model may read.
    if (work && !(await send('operator', 'GET', `${A}/calls`)).items.some((c: { route: string | null }) => c.route)) for (const sample of ['greeting', 'printer', 'notice', 'minutes', 'printer', 'greeting', 'health'])
      await send('operator', 'POST', '/runs', { initiativeId: work, task: TEST_TASK, input: { modelId: 'auto', sample } });
    // ---- Knowledge answers: the second agent with a runner (task agents.answer) ----
    // Its model comes first, because an agent may use only models approved before it was switched on. Then a new version of the agent, which grants that model and the search of the
    // procedures and nothing else, replaces the one registered above. Then two questions that the company's procedures answer. Each step is skipped when it is already done.
    { const answerer_ = async () => (await send('operator', 'GET', `${T}/choices`)).answerers.find((a: { name: string }) => a.name === 'knowledge-answerer') as { versionId: string; models: string[]; missingModels: string[] } | undefined;
      const ready = (a: Awaited<ReturnType<typeof answerer_>>) => !!a && a.models.includes(ANSWERS_GRANT) && !a.missingModels.length;
      if (!ready(await answerer_())) {
        const same = (await send('sponsor', 'GET', `${A}/models`)).items.find((m: { provider: string; name: string; version: string; status: string }) => m.provider === ANSWERS_MODEL.provider && m.name === ANSWERS_MODEL.name && m.version === ANSWERS_MODEL.version && m.status !== 'withdrawn');
        const model = same ?? await send('operator', 'POST', `${A}/models`, { ...ANSWERS_MODEL, location: 'hosted', maxClassification: 'internal', maxInputTokens: 20_000, maxOutputTokens: 300, timeoutMs: 1000, inputPrice: 3_000_000, outputPrice: 15_000_000, fallbackId: null });
        if (model.status === 'proposed') await send('reviewer', 'POST', `${A}/models/${model.id}/approve`);
        const entry = (await send('operator', 'GET', `${G}/agents`)).items.find((a: { name: string }) => a.name === 'knowledge-answerer'), live = entry?.versions.find((v: { status: string }) => v.status === 'active');
        if (live) { const made = await send('operator', 'POST', `${G}/agents/${entry.id}/versions`, { spec: { ...live.spec, models: [ANSWERS_GRANT], tools: ['procedure.search'], instructions: `${live.spec.purpose} Use only the passages you are given.` } }), tested = await send('operator', 'POST', `${G}/agent-versions/${made.id}/evaluations`, TYPED_RESULTS);
          await send('reviewer', 'POST', `${G}/agent-versions/${made.id}/activate`, { evaluationId: tested.id, replaces: live.id }); } }
      const answerer = await answerer_(), asked = (await send('sponsor', 'GET', '/initiatives')).items.find((i: { status: string; title: string }) => i.status === 'approved' && i.title === 'Knowledge answers')?.id ?? work;
      if (asked && ready(answerer) && !(await send('operator', 'GET', `${T}/answers`)).items.length) for (const question of ANSWER_QUESTIONS[org.profile] ?? [])
        await send('operator', 'POST', '/runs', { initiativeId: asked, task: 'agents.answer', input: { question, agentVersionId: answerer!.versionId } }); }
    // ---- End of Knowledge answers ----
    // ---- Parties and record matching (modules/data/parties.ts) ----
    // The company's customers, suppliers or members as three of its systems hold them, loaded by the operator. Most rows find their record by the rules; a few pairs wait for a person,
    // and the reviewer accepts the closest one, so that every state is there to see. A file that is already loaded is not sent again.
    { const M = `${D}/parties`, loaded = new Set(((await send('operator', 'GET', `${M}/sources`)).items as { loads: { fileHash: string }[] }[]).flatMap(s => s.loads.map(l => l.fileHash)));
      for (const f of partyFilesOf(org.profile)) if (!loaded.has(sha256(f.csv))) await send('operator', 'POST', `${M}/imports`, f);
      const pairs = (await send('reviewer', 'GET', `${M}/matches`)).items as { id: string; status: string }[], waiting = pairs.filter(m => m.status === 'proposed');
      if (waiting.length && pairs.every(m => m.status === 'proposed' || m.status === 'settled')) await send('reviewer', 'POST', `${M}/matches/${waiting[0]!.id}/decide`, { accept: true }); }
    // ---- End of parties ----
    /** Makes a registered agent runnable, the way the Knowledge answers block above does: the scripted model is approved first, because an agent may use only models approved before it was switched on,
     *  then a new version that grants that model and one tool, and nothing else, replaces the live one. Answers with the agent when it can run. Each step is skipped when it is already done. */
    const runner_ = async (name: string, list: 'matchers' | 'briefers', tool: string, how: string) => {
      type Listed = { name: string; versionId: string; models: string[]; missingModels: string[] };
      const find = async () => ((await send('operator', 'GET', `${T}/choices`))[list] as Listed[]).find(a => a.name === name), ready = (a: Listed | undefined) => !!a && a.models.includes(ANSWERS_GRANT) && !a.missingModels.length;
      if (!ready(await find())) {
        const same = (await send('sponsor', 'GET', `${A}/models`)).items.find((m: { provider: string; name: string; version: string; status: string }) => m.provider === ANSWERS_MODEL.provider && m.name === ANSWERS_MODEL.name && m.version === ANSWERS_MODEL.version && m.status !== 'withdrawn');
        const model = same ?? await send('operator', 'POST', `${A}/models`, { ...ANSWERS_MODEL, location: 'hosted', maxClassification: 'internal', maxInputTokens: 20_000, maxOutputTokens: 300, timeoutMs: 1000, inputPrice: 3_000_000, outputPrice: 15_000_000, fallbackId: null });
        if (model.status === 'proposed') await send('reviewer', 'POST', `${A}/models/${model.id}/approve`);
        const entry = (await send('operator', 'GET', `${G}/agents`)).items.find((a: { name: string }) => a.name === name), live = entry?.versions.find((v: { status: string }) => v.status === 'active');
        if (live) { const made = await send('operator', 'POST', `${G}/agents/${entry.id}/versions`, { spec: { ...live.spec, models: [ANSWERS_GRANT], tools: [tool], instructions: `${live.spec.purpose} ${how}` } }), tested = await send('operator', 'POST', `${G}/agent-versions/${made.id}/evaluations`, TYPED_RESULTS);
          await send('reviewer', 'POST', `${G}/agent-versions/${made.id}/activate`, { evaluationId: tested.id, replaces: live.id }); }
      }
      const agent = await find(); return ready(agent) ? agent : undefined;
    };
    // ---- Record matcher: the third agent with a runner (task agents.match) ----
    // It may read party records and nothing else. It is asked about every pair that waits for a person: it recommends, with what it rests on, and the reviewer still decides.
    // Nothing is asked again once a recommendation or a run of it exists.
    { const matcher = await runner_('record-matcher', 'matchers', 'party.read', 'Explain the recommendation from the evidence you are given, and decide nothing.');
      const records = (await send('sponsor', 'GET', '/initiatives')).items.find((i: { status: string; title: string }) => i.status === 'approved' && i.title === 'Record matching')?.id ?? work;
      if (records && matcher && !(await send('operator', 'GET', `${T}/recommendations`)).items.length)
        for (const m of ((await send('operator', 'GET', `${D}/parties/matches`)).items as { id: string; status: string }[]).filter(m => m.status === 'proposed'))
          await send('operator', 'POST', '/runs', { initiativeId: records, task: 'agents.match', input: { matchId: m.id, agentVersionId: matcher.versionId } }); }
    // ---- End of record matcher ----
    // ---- Weekly P&L brief: the fourth agent with a runner (task agents.brief) ----
    // It may read the figures and nothing else. One brief is written, if there is none: the sections come from the company's own records, and the model adds two sentences.
    { const writer = await runner_('weekly-pnl-brief', 'briefers', 'figures.read', 'Use only the figures you are given.');
      if (work && writer && !(await send('operator', 'GET', `${T}/briefs`)).items.length) {
        // A brief counts the runs before it. The recommendations just asked for get a moment to finish; the brief is written either way.
        for (let tries = 0; tries < 40; tries++) { const open = (await send('operator', 'GET', `${T}/recommendations`)).items.filter((r: { status: string }) => r.status === 'queued' || r.status === 'running'); if (!open.length) break; await new Promise(r => setTimeout(r, 500)); }
        await send('operator', 'POST', '/runs', { initiativeId: work, task: 'agents.brief', input: { agentVersionId: writer.versionId } }); } }
    // ---- End of weekly brief ----
    // A release of what runs here: proposed by the operator with the checks that were run, and approved by the reviewer if all of them passed. A release deploys nothing.
    const N = '/modules/engineering', release = !(await send('operator', 'GET', `${N}/releases`)).items.length && await checked?.();
    if (release) { const [running] = (await send('operator', 'GET', `${N}/contracts`)).items, { id } = await send('operator', 'POST', `${N}/releases`, { commit: release.commit, contractHash: running.hash, summary: 'All seven modules, with the four companies of the demo', breakingStatement: null });
      for (const e of release.evidence) await send('operator', 'POST', `${N}/releases/${id}/evidence`, e);
      const d = await send('reviewer', 'GET', `${N}/releases/${id}`);
      if (release.evidence.every(e => e.outcome === 'passed') && !d.comparison?.breaking) await send('reviewer', 'POST', `${N}/releases/${id}/approve`, { seen: d.seen, evidenceIds: d.evidence.map((e: { id: string }) => e.id), acceptBreaking: false }); }
    // A draft that lets the sponsor read the decision log, left for the reviewer to activate.
    const policies = await send('admin', 'GET', `${G}/policies`), active = policies.items.find((v: { status: string }) => v.status === 'active');
    if (active?.allow && !policies.items.some((v: { status: string }) => v.status === 'draft')) await send('admin', 'POST', `${G}/policies`, { note: 'Let the sponsor read the decision log', basedOn: active.version, allow: { ...active.allow, 'decision.read': [...new Set([...active.allow['decision.read'], 'sponsor'])] } });
  }
}
