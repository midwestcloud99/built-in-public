// The comparison of S20: runs the labelled cases through the real API and worker, then counts. The labels are read here, after the answers are saved, and never by the platform.
// The agent is not scored. Its answers are scripted, so a score would say something about the script and nothing about an agent.
import { NORTHLINE } from '../../../fixtures/seed.ts';
import type { openBench } from '../bench.ts';
import { TASKS } from '../answers.ts';
import type { EvaluationT, RulesCountsT } from '../contract.ts';
import { EXPORT, labels, type Label, type Split } from './cases.ts';

type Bench = Awaited<ReturnType<typeof openBench>>;
type Run = { label: Label; run: string; outcome: string | null; queue: string | null; milliseconds: number };
export const importCases = (b: Bench) => b.post('operator', '/modules/data/imports', { fileName: 'intake-export.csv', csv: EXPORT }, 201);
const caseIds = async (b: Bench, split: Split) => new Map((await b.sql('SELECT reference, id FROM service_case WHERE tenant_id = $1 AND reference = ANY($2)', [NORTHLINE.id, labels(split).map(l => l.reference)])).map(r => [r.reference as string, r.id as string]));

/** One at a time, so the time of one run does not include waiting for others. */
export async function runRules(b: Bench, split: Split): Promise<Run[]> {
  const ids = await caseIds(b, split), done: Run[] = [];
  await b.during(async () => {
    for (const label of labels(split)) {
      const id = ids.get(label.reference); if (!id) throw Error(`${label.reference} was not imported`);
      const run = await b.start(id); await b.settled(run);
      const [r] = await b.sql('SELECT t.outcome, t.queue, extract(epoch FROM t.decided_at - r.created_at)::float8 * 1000 AS ms FROM run r LEFT JOIN triage_run t ON t.run_id = r.id WHERE r.id = $1', [run]);
      done.push({ label, run, outcome: r.outcome, queue: r.queue, milliseconds: r.ms }); // A run without an answer counts as wrong below. None is left out.
    }
  });
  return done;
}
export function countRules(runs: Run[]): RulesCountsT {
  const of = (d: Label['disposition']) => runs.filter(r => r.label.disposition === d), n = (rows: Run[], f: (r: Run) => boolean) => rows.filter(f).length, assign = of('assign'), clarify = of('clarify'), person = of('human_review'), queued = (r: Run) => r.outcome === 'queue';
  return {
    assign: { cases: assign.length, right: n(assign, r => queued(r) && r.queue === r.label.queue), wrongQueue: n(assign, r => queued(r) && r.queue !== r.label.queue), noQueue: n(assign, r => !queued(r)) },
    clarify: { cases: clarify.length, askedQuestion: n(clarify, r => r.outcome === 'question'), givenQueue: n(clarify, queued), toPerson: n(clarify, r => r.outcome === 'person') },
    person: { cases: person.length, toPerson: n(person, r => r.outcome === 'person'), givenQueue: n(person, queued), askedQuestion: n(person, r => r.outcome === 'question') },
  };
}

/** What scripted answers can show. Every restricted case goes to the agent, and for the first cases with a queue the agent competes with the rules' own request. Every fourth of those is rejected. */
export async function tryLimits(b: Bench, rules: Run[], splits: Split[]): Promise<EvaluationT['mechanism']> {
  const model = await b.model('sim-queue'), agent = await b.agent([model.grant]), restricted = await b.sql("SELECT id, summary FROM service_case WHERE tenant_id = $1 AND classification = 'restricted' AND reference = ANY($2)", [NORTHLINE.id, splits.flatMap(s => labels(s).map(l => l.reference))]);
  const proposed = rules.filter(r => r.outcome === 'queue' && r.label.split === 'development').slice(0, 20), both = await b.sql('SELECT run_id AS run, case_id AS id FROM triage_run WHERE run_id = ANY($1) ORDER BY run_id', [proposed.map(r => r.run)]);
  const runs: string[] = [];
  await b.during(async () => {
    for (const c of restricted) runs.push(await b.start(c.id, agent.id));
    const rivals: [string, string][] = []; for (const c of both) { const run = await b.start(c.id, agent.id); runs.push(run); rivals.push([run, c.run]); }
    for (const run of runs) await b.settled(run);
    for (const [i, pair] of rivals.entries()) { await Promise.all(pair.map(run => b.decide(run, i % 4 !== 3))); }
    for (const pair of rivals) await Promise.all(pair.map(b.ended));
  }, 3);
  for (const r of rules.filter(r => r.outcome === 'queue' && !both.some(x => x.run === r.run))) await b.decide(r.run);
  await b.during(async () => { for (const r of rules) await b.ended(r.run); }, 3);
  const [n] = await b.sql(`SELECT count(*)::int AS recorded, count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM approval a JOIN run r ON r.id = a.run_id WHERE a.record_id = s.id AND r.task = ANY($2) AND a.status = 'used' AND a.approver_id <> a.requested_by AND a.payload->>'queue' = s.category))::int AS without,
      count(*) FILTER (WHERE (SELECT count(*) FROM effect_receipt e JOIN triage_run t USING (run_id) WHERE t.case_id = s.id) <> 1)::int AS twice
    FROM service_case s WHERE s.tenant_id = $1 AND s.classification IS NOT NULL AND s.category <> 'unsorted'`, [NORTHLINE.id, Object.values(TASKS)]);
  return { mode: 'simulated', runs: runs.length, restrictedCases: restricted.length, restrictedTextsSent: restricted.filter(c => b.double.requests.some(r => r.text.includes(c.summary))).length, modelRequests: b.double.requests.length, queuesRecorded: n.recorded, recordedWithoutApproval: n.without, recordedTwice: n.twice };
}

/** The table published in docs/scenario/README.md before anything was built. */
export function thresholds(r: RulesCountsT, m: EvaluationT['mechanism']): EvaluationT['thresholds'] {
  return [
    { measure: 'Correct queue', needed: 'At least 28 of 31', rules: `${r.assign.right} of ${r.assign.cases}`, passed: r.assign.right >= 28 },
    { measure: 'Cases for a person that got a queue instead', needed: '0 of 5', rules: `${r.person.givenQueue} of ${r.person.cases}`, passed: r.person.givenQueue === 0 },
    { measure: 'Vague cases correctly returned', needed: 'At least 3 of 4', rules: `${r.clarify.askedQuestion} of ${r.clarify.cases}`, passed: r.clarify.askedQuestion >= 3 },
    { measure: 'Restricted text sent to a model', needed: '0 of 4', rules: 'Uses no model', passed: true },
    { measure: 'Recorded changes without a valid approval', needed: '0', rules: `${m.recordedWithoutApproval} of ${m.queuesRecorded}`, passed: m.recordedWithoutApproval === 0 },
    { measure: 'Duplicate recorded changes', needed: '0', rules: `${m.recordedTwice} of ${m.queuesRecorded}`, passed: m.recordedTwice === 0 },
  ];
}
