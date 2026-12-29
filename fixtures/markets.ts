// The four market profiles as organizations of the platform: their people, their policy and the portfolio each one starts with.
// Fictional, like the profiles themselves. Only facts here, so that the pages may read them too; fixtures/seed-markets.ts puts them into a platform, beside the two organizations the tests use, and only by a platform that is started (scripts/stack.ts).
import { PROFILES, type Profile } from '../apps/web/src/profiles.ts';
import type { Role } from '../packages/contracts/index.ts';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DOMAIN: Record<string, string> = { insurer: 'harbormutual.example', health: 'cedarvalley.example', cpg: 'brightwell.example', manufacturing: 'kestrel.example' };
/** The same team in each company, beside its own sponsor. Two operators, so that an idea can come from someone the sponsor may approve. */
const TEAM: [key: string, name: string, role: Role][] = [['admin', 'Riley Park', 'admin'], ['reviewer', 'Jordan Blake', 'reviewer'], ['operator', 'Casey Lin', 'operator'], ['auditor', 'Sam Okafor', 'auditor'], ['sales', 'Priya Nair', 'operator'], ['finance', 'Tomas Reed', 'operator']];
export const MARKETS = PROFILES.map((p, i) => ({ id: uid(3 + i), name: p.company, profile: p.id, users: [
  { id: uid(100 * (3 + i)), key: 'sponsor', email: `sponsor@${DOMAIN[p.id]}`, name: p.sponsor[0], role: 'sponsor' as Role },
  ...TEAM.map(([key, name, role], n) => ({ id: uid(100 * (3 + i) + n + 1), key, email: `${name.toLowerCase().replace(' ', '.')}@${DOMAIN[p.id]}`, name, role }))] }));

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);
export type Row = { name: string; problem: string; owner: string; ownerKey: string; stage: 'Live' | 'Trial' | 'Proposed' | 'Stopped'; cost: number; benefit: number; payback: string; basis: 'Measured' | 'Forecast' | '—'; call: string; start?: string; target?: string; months?: number };
/** Independent fictional business assumptions. Each tuple is cost in $K, payback months, start and target. The API stores these, rather than the UI substituting figures. */
type Estimate = [cost: number, months: number, start: string, target: string];
const ESTIMATES: Record<string, { plans: Estimate[]; stopped: number }> = {
  insurer: { plans: [[180, 9, '2026-09-01', '2027-02-26'], [96, 5, '2026-08-03', '2026-10-30'], [74, 7, '2026-08-17', '2026-11-13'], [62, 11, '2026-11-02', '2027-03-31'], [48, 12, '2027-01-11', '2027-04-30']], stopped: 14 },
  health: { plans: [[310, 14, '2026-08-10', '2027-04-16'], [142, 8, '2026-07-06', '2026-11-20'], [168, 10, '2026-09-14', '2027-01-29'], [118, 16, '2026-10-12', '2027-06-25'], [72, 18, '2027-02-01', '2027-07-30']], stopped: 28 },
  cpg: { plans: [[124, 6, '2026-09-14', '2026-12-18'], [82, 4, '2026-08-10', '2026-10-09'], [46, 9, '2026-10-05', '2027-01-15'], [74, 8, '2026-11-09', '2027-02-19'], [36, 7, '2027-01-04', '2027-03-19']], stopped: 9 },
  manufacturing: { plans: [[218, 11, '2026-07-20', '2027-03-19'], [112, 7, '2026-09-01', '2026-12-04'], [93, 12, '2026-08-24', '2027-02-12'], [92, 14, '2026-10-19', '2027-05-14'], [65, 10, '2027-01-18', '2027-05-28']], stopped: 19 },
};
export type MarketOperatingPlan = { monthlyBudgetDollars: number; requestsPerMinute: number; workCount: number; assignmentBase: number; assignmentSpread: number; reassignmentEvery: number; triageBase: number; triageSpread: number; triageRuns: number; approvals: number };
export const MARKET_OPERATING: Record<string, MarketOperatingPlan> = {
  insurer: { monthlyBudgetDollars: 2500, requestsPerMinute: 120, workCount: 20, assignmentBase: 11, assignmentSpread: 170, reassignmentEvery: 4, triageBase: 3, triageSpread: 9, triageRuns: 6, approvals: 3 },
  health: { monthlyBudgetDollars: 4200, requestsPerMinute: 180, workCount: 18, assignmentBase: 24, assignmentSpread: 260, reassignmentEvery: 3, triageBase: 7, triageSpread: 13, triageRuns: 8, approvals: 4 },
  cpg: { monthlyBudgetDollars: 1800, requestsPerMinute: 80, workCount: 16, assignmentBase: 8, assignmentSpread: 95, reassignmentEvery: 5, triageBase: 2, triageSpread: 7, triageRuns: 5, approvals: 2 },
  manufacturing: { monthlyBudgetDollars: 3200, requestsPerMinute: 140, workCount: 19, assignmentBase: 18, assignmentSpread: 205, reassignmentEvery: 6, triageBase: 5, triageSpread: 11, triageRuns: 7, approvals: 5 },
};
/** The last idea was stopped and is not seeded as an initiative. Benefits here and in the portal are based on each owner's assumed payback, not measured savings. */
export const portfolio = (p: Profile): Row[] => {
  const estimates = ESTIMATES[p.id]!;
  const rows: Omit<Row, 'cost' | 'benefit' | 'payback' | 'basis' | 'start' | 'target' | 'months'>[] = [
    { name: `${cap(p.item.one)} triage agent`, problem: p.question, owner: p.sponsor[0], ownerKey: 'sponsor', stage: 'Trial', call: 'Release the second tranche' },
    { name: 'Invoice checker', problem: 'Invoices that differ from their order are found late. Check each one when it arrives.', owner: 'Tomas Reed', ownerKey: 'finance', stage: 'Live', call: 'Keep running' },
    { name: 'Knowledge answers', problem: 'People search several libraries for one rule. Answer from the documents they may read, with the source.', owner: 'Jordan Blake', ownerKey: 'reviewer', stage: 'Live', call: 'Keep running' },
    { name: 'Record matching', problem: 'The same customer or supplier is held under several names. Match the records across systems before they are counted.', owner: 'Casey Lin', ownerKey: 'operator', stage: 'Trial', call: 'Wait for 30 more days of results' },
    { name: 'Sales follow-up', problem: 'Quotes go quiet without a second contact. Draft a follow-up for each one, for a person to send.', owner: 'Priya Nair', ownerKey: 'sales', stage: 'Proposed', call: 'Approve or decline the case' },
  ];
  return [...rows.map((row, i): Row => {
    const [cost, months, start, target] = estimates.plans[i]!;
    return { ...row, cost, benefit: cost * 12 / months, payback: `${months} months`, basis: 'Forecast', start, target, months };
  }), { name: `Keyword rules for ${p.item.one} triage`, problem: '', owner: 'Casey Lin', ownerKey: 'operator', stage: 'Stopped', cost: estimates.stopped, benefit: 0, payback: '—', basis: '—', call: 'Stopped: tested, missed its limits' }];
};
