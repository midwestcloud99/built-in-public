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
/** What each company has under way. Cost and benefit in thousands of dollars. The last one was stopped and is not an initiative of the platform. */
export const portfolio = (p: Profile): Row[] => [
  { name: `${cap(p.item.one)} triage agent`, problem: p.question, owner: p.sponsor[0], ownerKey: 'sponsor', stage: 'Trial', cost: 180, benefit: 620, payback: '9 months', basis: 'Measured', call: 'Release the second tranche', start: '2026-09-01', target: '2027-02-26', months: 9 },
  { name: 'Invoice checker', problem: 'Invoices that differ from their order are found late. Check each one when it arrives.', owner: 'Tomas Reed', ownerKey: 'finance', stage: 'Live', cost: 96, benefit: 410, payback: '5 months', basis: 'Measured', call: 'Keep running', start: '2026-08-03', target: '2026-10-30', months: 5 },
  { name: 'Knowledge answers', problem: 'People search several libraries for one rule. Answer from the documents they may read, with the source.', owner: 'Jordan Blake', ownerKey: 'reviewer', stage: 'Live', cost: 74, benefit: 230, payback: '7 months', basis: 'Measured', call: 'Keep running', start: '2026-08-17', target: '2026-11-13', months: 7 },
  { name: 'Record matching', problem: 'The same customer or supplier is held under several names. Match the records across systems before they are counted.', owner: 'Casey Lin', ownerKey: 'operator', stage: 'Trial', cost: 62, benefit: 190, payback: '11 months', basis: 'Forecast', call: 'Wait for 30 more days of results', start: '2026-11-02', target: '2027-03-31', months: 11 },
  { name: 'Sales follow-up', problem: 'Quotes go quiet without a second contact. Draft a follow-up for each one, for a person to send.', owner: 'Priya Nair', ownerKey: 'sales', stage: 'Proposed', cost: 48, benefit: 150, payback: '12 months', basis: 'Forecast', call: 'Approve or decline the case', start: '2027-01-11', target: '2027-04-30', months: 12 },
  { name: `Keyword rules for ${p.item.one} triage`, problem: '', owner: 'Casey Lin', ownerKey: 'operator', stage: 'Stopped', cost: 14, benefit: 0, payback: '—', basis: '—', call: 'Stopped: tested, missed its limits' },
];
