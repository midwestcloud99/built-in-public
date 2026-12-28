// The facts of the one fictional story that the demo tells (scripts/demo).
// Nothing here comes from the test questions, the case labels or the expected answers, and the platform itself never reads this file.
export const TITLE = 'Decide whether to automate case triage', PROBLEM = 'Cases reach the wrong queue. Find out whether automation is worth buying.';
/** The sponsor's estimates for it. Invented, like everything else here. */
export const PLAN = { hardCostCents: 4_800_000, roiMonths: 9, startDate: '2026-12-01', targetDate: '2027-02-26' } as const;
/** Two more ideas, so that the portfolio is more than one line. They are proposed before the story's own and nothing else happens to them. */
export const OTHER_IDEAS = [
  { title: 'Replace the intake form', problem: 'Requesters pick a category from a list of forty. Find out whether a shorter form sends more cases to the right queue.', owner: 'operator', hardCostCents: 600_000, roiMonths: 4, startDate: '2026-11-16', targetDate: '2026-12-18' },
  { title: 'Self-service password reset', problem: 'Password resets are a large share of cases. Find out whether people can do them without the help desk.', owner: 'admin', hardCostCents: 3_200_000, roiMonths: 12, startDate: '2027-01-11', targetDate: '2027-04-30' },
] as const;
/** Asked by two people, of whom one may read the source. Written for the story and not one of the test questions. */
export const QUESTION = 'Should an affected laptop be switched off or disconnected?';
/** One case the agent may read, and a restricted one that never reaches a model. */
export const ORDINARY = 'NL-0012', RESTRICTED = 'NL-0010';
/** What the import has to report, or the story stops. */
export const IMPORT = { rows: 110, accepted: 100, duplicates: 4, quarantined: 6 };

const model = { version: '1', maxClassification: 'internal', maxInputTokens: 20_000, maxOutputTokens: 300, timeoutMs: 1000, inputPrice: 3_000_000, outputPrice: 15_000_000 } as const;
/** Three names of one simulated provider. The second never answers in time, so the first steps in. */
export const MODELS = {
  spare: { ...model, provider: 'simulated-b', name: 'sim-answers', location: 'local' },
  slow: { ...model, provider: 'simulated-a', name: 'sim-stalls', location: 'hosted' },
  queue: { ...model, provider: 'simulated-a', name: 'sim-queue', location: 'hosted' },
} as const;

const limits = { models: ['simulated-a.sim-queue.1'], tools: ['case.read', 'procedure.search', 'case.propose-queue'], maxClassification: 'internal', memoryDays: 0, stopConditions: 'One model request, or five minutes.', suite: { name: 'Limits around the agent', criticalCases: 1, qualityCases: 1, qualityNeeded: 1 } };
export const AGENTS = {
  triage: { name: 'case-triage', spec: { ...limits, purpose: 'Sort one service case. A person approves every queue.', instructions: 'You sort service cases for a help desk.', riskTier: 'R2', budgetCents: 10 } },
  /** Riskier, so two people have to agree. It never runs. */
  security: { name: 'security-triage', spec: { ...limits, purpose: 'Suggest a queue for a possible security case. A person decides.', instructions: 'Read one case. Suggest one queue, or pass it to a person.', riskTier: 'R3', budgetCents: 2 } },
} as const;
/** Typed in, and it says so. */
export const TYPED_RESULTS = { criticalPassed: 1, qualityPassed: 1, limitations: 'Typed in for a demo. The answers of its model are scripted.', evidence: 'None. No test was run.' };

/** What the sponsor sees when deciding, with the second file still held: hours of triage on record, and forecast net hours a month at that volume and at the assumed one. */
export const DECISION = { cases: 100, triageHours: 11.5, netHours: -13.85, netHoursAssumed: 53.8 };
/** The same numbers out of a review, rounded as on the page. */
export const numbersOf = ({ case: { baseline: b, forecast: f } }: { case: { baseline: { cases: number; triageMinutes: number }; forecast: Record<'atRecordedVolume' | 'chosen', { netHours: number }> } }): typeof DECISION =>
  ({ cases: b.cases, triageHours: Math.round(b.triageMinutes / 6) / 10, netHours: f.atRecordedVolume.netHours, netHoursAssumed: f.chosen.netHours });

export const REASONS = { funding: 'The limits are clear and nothing is claimed yet.', queue: 'I read the case, and this queue fits it.', stop: 'Possible account takeover', scale: 'The demo looks good.' };
export const RELEASE = 'All seven modules';
