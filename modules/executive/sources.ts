// Everything this module reads from others. Nothing here writes.
import type { Tx } from '../../packages/persistence/index.ts';
import { sha256 } from '../../packages/security/credentials.ts';
import { readCases, readReconciliation } from '../data/cases.ts';
import type { CaseT as ServiceCase } from '../data/contract.ts';
import knowledge from '../knowledge/results.json' with { type: 'json' };
import type { AgentVersionT, BaselineT, ReviewT } from './contract.ts';

const DATA = '/platform/modules/data', PAGE = 1000, SAVED = 'Knowledge evaluation';
/** The records themselves are added up here as well, and must agree with the totals of the Data module. */
export async function readBaseline(tx: Tx): Promise<{ baseline: BaselineT; cases: Map<string, ServiceCase>; held: number; quarantined: number }> {
  const totals = await readReconciliation(tx), cases = new Map<string, ServiceCase>(), files = new Map<string, BaselineT['files'][number]>();
  for (let before: string | null = null; ;) {
    const page: ServiceCase[] = await readCases(tx, { before, limit: PAGE });
    for (const c of page) { cases.set(c.id, c); const f = files.get(c.source.importId); if (f) f.cases++; else files.set(c.source.importId, { id: c.source.importId, fileName: c.source.fileName, fileHash: c.source.fileHash, cases: 1 }); }
    if (page.length < PAGE) break;
    before = page.at(-1)!.id;
  }
  const all = [...cases.values()], opened = all.map(c => c.openedAt).sort(), t = totals.cases;
  const facts = {
    cases: t.total, triageMinutes: t.triageMinutes, reassigned: t.reassigned, reassignments: t.reassignments, medianMinutesToFirstAssignment: t.medianMinutesToFirstAssignment, firstOpened: opened[0] ?? null, lastOpened: opened.at(-1) ?? null,
    balanced: totals.balanced && all.length === t.total && all.reduce((s, c) => s + c.triageMinutes, 0) === t.triageMinutes, files: [...files.values()].sort((a, b) => a.id < b.id ? -1 : 1),
  };
  return { baseline: { ...facts, hash: sha256(JSON.stringify(facts)) }, cases, held: totals.files.held, quarantined: totals.rows.quarantined };
}

export async function readRuns(tx: Tx, initiativeId: string): Promise<ReviewT['runs']> {
  const { rows } = await tx.query('SELECT status, count(*)::int AS n FROM run WHERE initiative_id = $1 GROUP BY status ORDER BY status', [initiativeId]);
  const { rows: latest } = await tx.query('SELECT r.id, r.task, r.status FROM run r WHERE r.initiative_id = $1 ORDER BY (SELECT min(e.seq) FROM event e WHERE e.run_id = r.id) DESC NULLS LAST, r.id LIMIT 3', [initiativeId]);
  return { total: rows.reduce((s, r) => s + r.n, 0), byStatus: Object.fromEntries(rows.map(r => [r.status, r.n])), latest };
}

/** The versions of agents in the register: those given, or all that can still be asked for. */
export const readAgentVersions = async (tx: Tx, ids?: string[]): Promise<AgentVersionT[]> =>
  (await tx.query(`SELECT v.id, a.name, v.version, v.status FROM agent_version v JOIN agent a ON a.id = v.agent_id WHERE ${ids ? 'v.id = ANY($1::uuid[])' : "v.status IN ('candidate','active') AND $1::uuid[] IS NULL"} ORDER BY a.name, v.version DESC LIMIT 200`, [ids ?? null])).rows;

/** Controls that are not in place. Four facts come from tables of modules that offer no function for them yet. */
export async function readGaps(tx: Tx, about: { kind: string; agent: AgentVersionT | null; otherAgent: boolean; initiativeApproved: boolean; unreadable: boolean; balanced: boolean; baselineCurrent: boolean; held: number; quarantined: number }): Promise<ReviewT['gaps']> {
  const { rows: [r] } = await tx.query(`SELECT EXISTS (SELECT 1 FROM release WHERE status = 'approved') AS release, EXISTS (SELECT 1 FROM model_budget) AS budget, EXISTS (SELECT 1 FROM ai_model WHERE status = 'approved' AND mode = 'live') AS live`);
  const fresh = knowledge.heldOut.answerable, tuned = knowledge.development.answerable;
  const at = (label: string, module: string) => ({ label, path: `/platform/modules/${module}` }), data = { label: 'Data Platform, totals', path: DATA };
  const list: [boolean, string, boolean, ReviewT['gaps'][number]['source']][] = [
    [!about.balanced, 'The baseline records do not add up.', true, data],
    [!about.initiativeApproved, 'The initiative has its own approval, apart from this case. It is still missing, so no work can start.', true, { label: 'Initiatives and runs', path: '/platform' }],
    [about.unreadable, 'The results could not be read, so none of them count.', true, at('Agent Platform', 'agents')],
    [about.kind === 'ai_assisted' && !about.agent, 'The case does not name an agent version, so no result of an agent can count.', true, at('Agent register', 'governance')],
    [!!about.agent && about.agent.status !== 'active', `The agent this case asks for, ${about.agent?.name} version ${about.agent?.version}, is not active.`, true, at('Agent register', 'governance')],
    [about.otherAgent, 'An agent has worked for this initiative under this version, but the case does not ask for one. The limits for AI would be skipped.', true, at('Agent Platform', 'agents')],
    [about.kind === 'ai_assisted' && !r.live, 'No real model is connected, so how well the agent sorts cases cannot be measured.', false, at('AI Infrastructure, models', 'ai-infrastructure')],
    [about.kind === 'ai_assisted' && !r.budget, 'No model budget is set, so every model request is refused.', false, at('AI Infrastructure, budget', 'ai-infrastructure')],
    [!about.baselineCurrent, 'The records changed since the case was proposed. The forecast still uses the older ones.', false, data],
    [about.held > 0, `${about.held} ${about.held === 1 ? 'file is' : 'files are'} held because the columns changed, so ${about.held === 1 ? 'its' : 'their'} cases are not in the baseline.`, false, data],
    [about.quarantined > 0, `${about.quarantined} ${about.quarantined === 1 ? 'row was' : 'rows were'} set aside as faulty and ${about.quarantined === 1 ? 'is' : 'are'} not in the baseline.`, false, data],
    [!r.release, 'No release of the platform has been approved.', false, at('Engineering, releases', 'engineering')],
    // Two numbers and no sum: only questions the search was not tuned on are a fair test.
    [fresh.firstQuoteRight + tuned.firstQuoteRight < fresh.asked + tuned.asked, `Knowledge search quoted the right passage first for ${fresh.firstQuoteRight} of ${fresh.asked} questions it had not been tuned on, and ${tuned.firstQuoteRight} of ${tuned.asked} it had. The target is all of them.`, false, at(SAVED, 'knowledge')],
  ];
  return list.filter(([applies]) => applies).map(([, text, blocks, source]) => ({ text, blocks, saved: source.label === SAVED, source }));
}
