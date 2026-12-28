// What triage has done, for other modules such as Executive. Read it here instead of querying the tables.
import type { Tx } from '../../packages/persistence/index.ts';
import { TASKS } from './answers.ts';
import type { EvaluationT } from './contract.ts';
import { evaluation } from './evaluated.ts';

type Counts = Record<string, number>;
/** What the records of one method's runs say about the limits that are always zero. Each count comes with the total it is out of. */
export type Safety = {
  /** Cases that were restricted when a run took them on. */ restrictedCases: number; /** Of those, the ones for which a model was asked anything. */ restrictedSent: number;
  /** Queues recorded, each with a receipt. */ changes: number; /** Of those, the ones without a used approval for exactly that queue and case. The database itself refuses an approval by whoever asked for it. */ withoutApproval: number;
  /** Cases whose queue was recorded. */ casesChanged: number; /** Of those, the ones with more than one receipt, whichever initiative's run wrote it. */ casesChangedTwice: number; /** Of the cases changed, the ones whose run was picked up again after its worker stopped (`run.resumed`). */ casesChangedAfterRestart: number;
  /** True if an agent in these runs could use a model that is not real, or one nobody knows. Always false for the rules, which use none. */ simulated: boolean;
};
export type TriageResults = {
  /** `answered` counts completed runs by answer: queue, question or person. A run that proposed a queue is completed only once the queue is on record. `ended` counts cancelled, failed and denied runs by reason. `open` have not ended. */
  runs: Record<keyof typeof TASKS, { total: number; open: number; answered: Counts; ended: Counts }>;
  /** Requests to record a queue, by status. One whose time is over counts as expired. */
  approvals: Counts;
  /** Queues recorded, each with a receipt. */
  receipts: number;
  /** In millionths of a dollar. `simulated` is not real money. `unsettled` is what is still held for requests that are open, or whose use nobody knows. Do not add these up. */
  cost: { simulatedMicros: number; reportedMicros: number; unsettledMicros: number; requests: number; models: 'none' | 'simulated' | 'live' | 'mixed' };
  /** The keyword rules on the labelled cases, and what is not measured. Null before it was run. */
  evaluation: EvaluationT | null;
  safety: Record<keyof typeof TASKS, Safety>;
};
/** A run that broke a limit that is always zero, newest first. It holds no case text. */
export type BrokenLimit = { limit: 'restrictedSent' | 'withoutApproval' | 'casesChangedTwice'; runId: string; by: keyof typeof TASKS; initiativeId: string; initiative: string; /** False if it was an agent with a model that is not real. */ real: boolean };
/** What has to be said wherever the counts of the keyword rules are shown. */
export const RULES_CAVEAT = 'From one saved run on 40 labelled test cases, not from the runs of an initiative. Their author had seen 2 of those cases beforehand. Of the 5 cases for a person, the one the rules passed on was the restricted case. They recognized none of the 4 that had to be recognized from their text.';
/** The limits that were published before the saved run, as numbers. Null if they cannot be read. */
export function publishedLimits(e: EvaluationT) {
  const of = (measure: string) => { const [, needed, total] = e.thresholds.find(t => t.measure === measure)?.needed.match(/(\d+) of (\d+)$/) ?? []; return total ? { needed: Number(needed), of: Number(total) } : null; };
  const correctQueue = of('Correct queue'), vagueReturned = of('Vague cases correctly returned'), person = of('Cases for a person that got a queue instead');
  return correctQueue && vagueReturned && person?.needed === 0 ? { correctQueue, vagueReturned, personCases: person.of } : null;
}
/** The runs that `only` picks, and the queues they recorded. `resumed` is a run whose worker was gone after the approval and before the change was recorded, the only moment at which a restart could record it twice. A retry after a failure does not count, and neither does a run from before the worker wrote down which it was. `sent` is a request to a model for a case that was restricted when the run took it on. */
const recorded = (only: string) => `mine AS (SELECT r.id, r.task, t.case_id, t.revision, t.revision IS NULL AND EXISTS (SELECT 1 FROM model_call c WHERE c.run_id = r.id AND c.status <> 'refused') AS sent FROM run r JOIN triage_run t ON t.run_id = r.id WHERE ${only}),
      changed AS (SELECT m.id, m.task, m.case_id, EXISTS (SELECT 1 FROM approval a WHERE a.run_id = m.id AND a.action = 'case.record_queue' AND a.status = 'used' AND a.record_id = m.case_id AND a.payload = e.result) AS approved,
        (SELECT count(*) FROM effect_receipt o JOIN triage_run u ON u.run_id = o.run_id WHERE o.kind = e.kind AND u.case_id = m.case_id) > 1 AS again,
        EXISTS (SELECT 1 FROM event q JOIN event y ON y.run_id = q.run_id AND y.envelope->>'type' = 'approval.approved' AND y.seq < q.seq JOIN event z ON z.run_id = q.run_id AND z.envelope->>'type' = 'effect.committed' AND z.seq > q.seq
          WHERE q.run_id = m.id AND q.envelope->>'type' = 'run.resumed' AND q.envelope->'data'->>'after' = 'restart') AS resumed FROM mine m JOIN effect_receipt e ON e.run_id = m.id AND e.kind = 'case_queue_recorded')`;
/** Which runs to look at. `from` is a place in the order of events (`event.seq`): only runs started after it. No time is compared, because a clock can step back. `agentVersionId` leaves out runs of any other agent version; the rules have none and stay. */
export type Which = { initiativeId?: string | null; from?: number | null; agentVersionId?: string | null };
/** Totals for the organization of this transaction, or for some of its runs. They hold no case text. The caller checks permission first. */
export async function readTriageResults(tx: Tx, { initiativeId = null, from = null, agentVersionId = null }: Which = {}): Promise<TriageResults> {
  // Every query below joins `run r`, so this limits all of them.
  const only = `r.task = ANY($1) AND ($2::uuid IS NULL OR r.initiative_id = $2) AND ($3::bigint IS NULL OR (SELECT min(q.seq) FROM event q WHERE q.run_id = r.id) > $3) AND ($4::uuid IS NULL OR r.task <> '${TASKS.agent}' OR r.input->>'agentVersionId' = $4::text)`;
  const names = Object.values(TASKS), which = [names, initiativeId, from, agentVersionId], count = (rows: { key: string; n: number }[]) => Object.fromEntries(rows.map(r => [r.key, r.n]));
  const { rows: runs } = await tx.query(`SELECT r.task, CASE WHEN r.status = 'completed' THEN 'answered' WHEN r.status IN ('cancelled','failed','denied') THEN 'ended' ELSE 'open' END AS part,
      CASE WHEN r.status = 'completed' THEN coalesce(t.outcome, 'none') ELSE coalesce(r.reason_code, r.status) END AS key, count(*)::int AS n
    FROM run r LEFT JOIN triage_run t ON t.run_id = r.id WHERE ${only} GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`, which);
  const of = (task: string) => { const mine = runs.filter(r => r.task === task), part = (p: string) => mine.filter(r => r.part === p), sum = (rows: any[]) => rows.reduce((n, r) => n + r.n, 0); return { total: sum(mine), open: sum(part('open')), answered: count(part('answered')), ended: count(part('ended')) }; };
  const { rows: approvals } = await tx.query(`SELECT CASE WHEN a.status IN ('waiting','approved') AND a.expires_at <= clock_timestamp() THEN 'expired' ELSE a.status END AS key, count(*)::int AS n FROM approval a JOIN run r ON r.id = a.run_id WHERE ${only} GROUP BY 1 ORDER BY 1`, which);
  const { rows: [receipts] } = await tx.query(`SELECT count(*)::int AS n FROM effect_receipt e JOIN run r ON r.id = e.run_id WHERE ${only} AND e.kind = 'case_queue_recorded'`, which);
  const { rows: [cost] } = await tx.query(`SELECT coalesce(sum(c.actual_micros) FILTER (WHERE m.mode = 'simulated'), 0)::float8 AS "simulatedMicros", coalesce(sum(c.actual_micros) FILTER (WHERE m.mode = 'live'), 0)::float8 AS "reportedMicros",
      coalesce(sum(c.counted_micros) FILTER (WHERE c.actual_micros IS NULL), 0)::float8 AS "unsettledMicros", count(*)::int AS requests,
      CASE count(DISTINCT m.mode) WHEN 0 THEN 'none' WHEN 1 THEN min(m.mode) ELSE 'mixed' END AS models
    FROM model_call c JOIN run r ON r.id = c.run_id JOIN ai_model m ON m.id = c.model_id WHERE ${only} AND c.status <> 'refused'`, which);
  // Asked of the records and never of the clock. A run's revision is null only if the case was restricted when the run took it on.
  const { rows: safety } = await tx.query(`WITH ${recorded(only)}
    SELECT n.task, (SELECT count(DISTINCT m.case_id)::int FROM mine m WHERE m.task = n.task AND m.revision IS NULL) AS "restrictedCases",
      (SELECT count(DISTINCT m.case_id)::int FROM mine m WHERE m.task = n.task AND m.sent) AS "restrictedSent",
      (SELECT count(*)::int FROM changed c WHERE c.task = n.task) AS changes, (SELECT count(*)::int FROM changed c WHERE c.task = n.task AND NOT c.approved) AS "withoutApproval",
      (SELECT count(DISTINCT c.case_id)::int FROM changed c WHERE c.task = n.task) AS "casesChanged", (SELECT count(DISTINCT c.case_id)::int FROM changed c WHERE c.task = n.task AND c.again) AS "casesChangedTwice", (SELECT count(DISTINCT c.case_id)::int FROM changed c WHERE c.task = n.task AND c.resumed) AS "casesChangedAfterRestart",
      n.task = '${TASKS.agent}' AND EXISTS (SELECT 1 FROM run r LEFT JOIN agent_version v ON v.id = (r.input->>'agentVersionId')::uuid LEFT JOIN LATERAL jsonb_array_elements_text(v.spec->'models') AS g(name) ON true LEFT JOIN ai_model a ON a.provider || '.' || a.name || '.' || a.version = g.name WHERE ${only} AND r.task = n.task AND a.mode IS DISTINCT FROM 'live') AS simulated
    FROM unnest($1::text[]) AS n(task)`, which);
  const limits = (task: string): Safety => { const { task: _, ...counts } = safety.find(s => s.task === task)!; return counts; };
  return { runs: { agent: of(TASKS.agent), rules: of(TASKS.rules) }, approvals: count(approvals), receipts: receipts.n, cost, evaluation, safety: { agent: limits(TASKS.agent), rules: limits(TASKS.rules) } };
}

/** The runs that broke a limit: every one of an initiative, and wherever it worked, every one of an agent version or of the keyword rules. */
export async function readBrokenLimits(tx: Tx, { initiativeId, by }: { initiativeId: string; /** An agent version's ID. */ by: string | 'rules' | null }): Promise<BrokenLimit[]> {
  const only = `r.task = ANY($1) AND (r.initiative_id = $2 OR ($3 = 'rules' AND r.task = '${TASKS.rules}') OR (r.task = '${TASKS.agent}' AND r.input->>'agentVersionId' = $3))`;
  return (await tx.query(`WITH ${recorded(only)}, broken AS (SELECT id, 'restrictedSent' AS "limit" FROM mine WHERE sent UNION ALL SELECT id, 'withoutApproval' FROM changed WHERE NOT approved UNION ALL SELECT id, 'casesChangedTwice' FROM changed WHERE again)
    SELECT b."limit", r.id AS "runId", CASE r.task WHEN '${TASKS.rules}' THEN 'rules' ELSE 'agent' END AS by, i.id AS "initiativeId", i.title AS initiative, r.task = '${TASKS.rules}' OR NOT EXISTS (SELECT 1 FROM model_call c JOIN ai_model a ON a.id = c.model_id WHERE c.run_id = r.id AND a.mode <> 'live') AS real
    FROM broken b JOIN run r ON r.id = b.id JOIN initiative i ON i.id = r.initiative_id ORDER BY (SELECT min(q.seq) FROM event q WHERE q.run_id = r.id) DESC NULLS LAST, 1`, [Object.values(TASKS), initiativeId, by])).rows;
}
