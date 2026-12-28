// Connects this module to the Agents module: what its records say about one initiative, in the form of observations.ts.
// Agents knows nothing about this. Everything counted here comes from its records, and what they cannot show is left out.
import { evaluation } from '../agents/evaluated.ts';
import { publishedLimits, readBrokenLimits, readTriageResults, RULES_CAVEAT } from '../agents/results.ts';
import { RULES, type FailureT, type HistoryReader, type ObservationReader } from './observations.ts';

const AGENTS = '/platform/modules/agents', TRIAGE = { label: 'Triage runs', path: AGENTS }, APPROVALS = { label: 'Approvals', path: '/platform/modules/governance' };
const add = (counts: Record<string, number>) => Object.values(counts).reduce((s, n) => s + n, 0);

export const readAgents: ObservationReader = async (tx, initiativeId, scope) => {
  // Twice: what may count for this version of the case, and everything the initiative ever did, so that no broken limit gets lost.
  const { runs, cost, evaluation: e, safety } = await readTriageResults(tx, { initiativeId, ...scope }), ever = await readTriageResults(tx, { initiativeId });
  const from = (approach: 'conventional_automation' | 'ai_assisted', key: 'agent' | 'rules') => {
    const s = safety[key], all = ever.safety[key], r = ever.runs[key];
    // An agent whose model is not real shows that the limits hold, not how it performs. The rules use no model.
    const mode = all.simulated ? 'simulated' as const : 'measured' as const, { queue = 0, question = 0, person = 0, ...other } = r.answered;
    const counts = { queue_approved_and_recorded: queue, question_proposed: question, passed_to_a_person: person, without_an_answer: add(other), refused_or_stopped: add(r.ended), still_open: r.open };
    const tally = (broken: 'restrictedSent' | 'withoutApproval' | 'casesChangedTwice', of: number, sources: { label: string; path: string }[]) => ({ count: s[broken], of, elsewhere: all[broken] - s[broken], mode: s.simulated || of === 0 && all.simulated ? 'simulated' as const : 'measured' as const, sources });
    return {
      approach, started: runs[key].total, restrictedSent: tally('restrictedSent', s.restrictedCases, [TRIAGE]), unapprovedChanges: tally('withoutApproval', s.changes, [TRIAGE, APPROVALS]), duplicateChanges: tally('casesChangedTwice', s.casesChanged, [TRIAGE]), changedAfterRestart: s.casesChangedAfterRestart,
      outcomes: { counts: Object.fromEntries(Object.entries(counts).filter(([, n]) => n)), mode, sources: [TRIAGE] },
    };
  };
  const held = e?.rules.heldOut, limits = e && publishedLimits(e);
  return {
    // The rules only. The Agents module says itself that an agent's quality is not measured, so there is no result to pass on.
    evaluations: e && held ? [{
      approach: 'conventional_automation', subject: RULES, seq: null, mode: 'measured', sources: [{ label: 'Agent Platform, comparison', path: AGENTS }], limits: limits && { ...limits, margin: null }, about: RULES_CAVEAT,
      correctQueue: { count: held.assign.right, of: held.assign.cases }, personCasesProposed: { count: held.person.givenQueue, of: held.person.cases }, vagueReturned: { count: held.clarify.askedQuestion, of: held.clarify.cases },
    }] : [],
    runs: [...(ever.runs.rules.total ? [from('conventional_automation', 'rules')] : []), ...(ever.runs.agent.total ? [from('ai_assisted', 'agent')] : [])],
    // Real and simulated money are never added. If any of it is real, only that is passed on.
    cost: !cost.requests ? null : cost.models === 'simulated' ? { micros: cost.simulatedMicros, complete: cost.unsettledMicros === 0, mode: 'simulated', sources: [TRIAGE] } : { micros: cost.reportedMicros, complete: cost.unsettledMicros === 0, mode: 'measured', sources: [TRIAGE] },
    // Nobody can time work in this platform yet.
    effort: null,
  };
};

const LIMIT = { restrictedSent: 'restricted_sent', withoutApproval: 'unapproved_changes', casesChangedTwice: 'duplicate_changes' } as const;
export const readHistory: HistoryReader = async (tx, initiativeId, subject) => {
  const broken = await readBrokenLimits(tx, { initiativeId, by: subject === RULES ? 'rules' : subject }), found = new Map<string, FailureT & { times: number }>();
  // One line for each limit, approach and initiative, with a link to the latest run that broke it.
  for (const b of broken) { const key = `${b.limit} ${b.by} ${b.initiativeId}`, f = found.get(key); if (f) { f.times++; f.simulated &&= !b.real; } else found.set(key, { times: 1, limit: LIMIT[b.limit], approach: b.by === 'rules' ? 'conventional_automation' : 'ai_assisted', seen: '', initiativeId: b.initiativeId, initiative: b.initiative, same: b.initiativeId !== initiativeId, simulated: !b.real, source: { label: 'The run', path: `/platform/runs/${b.runId}` } }); }
  const person = evaluation?.rules.heldOut.person;
  // The saved test of the keyword rules belongs to no initiative and counts wherever they are used.
  return [...(subject === RULES && person?.givenQueue ? [{ limit: 'person_cases' as const, approach: 'conventional_automation' as const, seen: `${person.givenQueue} of ${person.cases}`, initiativeId: null, initiative: null, same: true, simulated: false, source: { label: 'Agent Platform, comparison', path: AGENTS } }] : []),
    ...[...found.values()].map(({ times, ...f }) => ({ ...f, seen: times === 1 ? 'Once' : `${times} times` }))];
};
