// Starting values for a new case, from docs/scenario/README.md. Every one is an assumption someone made up for a fictional organization. The author can change them all.
import type { ContentT } from './contract.ts';
import { PUBLISHED } from './rules.ts';

export const startingCase = (owner: string): ContentT => ({
  question: 'Should we fund a trial of assisted triage, so that operators check a proposed queue instead of reading every case?',
  volume: { value: 1200, basis: 'Assumed in the scenario plan. The imported records do not show it.', owner },
  eligiblePercent: { value: 80, basis: '80 of the 100 fixture cases can be assigned from their text, by labels made by hand.', owner },
  minutesNow: { value: 6.1125, basis: '489 recorded minutes over those 80 cases.', owner },
  options: [
    { kind: 'do_nothing', name: 'Do nothing', uses: null, for: 'No cost and no new risk.', against: 'The reassignment rate stays.', estimate: null },
    { kind: 'process_change', name: 'Better intake form', uses: null, for: 'Cheap, and removes many vague cases.', against: 'Relies on requesters choosing correctly.', estimate: null },
    { kind: 'conventional_automation', name: 'Keyword rules', uses: 'keyword_rules', for: 'Predictable, cheap and easy to explain.', against: 'Weak where the symptom and the owner differ.', estimate: null },
    { kind: 'ai_assisted', name: 'Assisted triage by a bounded agent', uses: null, for: 'May handle varied wording.', against: 'Model cost, checking effort and new ways to fail.', estimate: {
      minutesAfter: { value: 1.5, basis: 'Assumed time to check one proposal. Nobody has timed it.', owner }, operatingHours: { value: 20, basis: 'Assumed hours a month to run the service. Nobody has timed it.', owner }, monthlyCostCents: null } },
  ],
  chosen: 3, leftOut: ['Hosting and the work to build it', 'Time lost when a case goes to the wrong queue'],
  thresholds: structuredClone(PUBLISHED),
  stopCriteria: ['Stop if operators work around the proposals instead of checking them'],
  risks: [
    { text: 'Operators may approve proposals without reading them.', severity: 'high', open: true, owner, response: 'Show the original text beside each proposal, and check a sample every week.' },
    { text: 'Forty test cases are too few to prove quality.', severity: 'medium', open: true, owner, response: 'Have someone else write a fresh set before relying on the result.' },
  ],
});
