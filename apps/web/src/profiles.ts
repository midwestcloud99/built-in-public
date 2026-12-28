// Four invented companies in four markets, to judge the screens with. None exists. Their facts and source tables were written here by hand; what a sponsor watches is named here and counted by the platform.
// The platform behind the screens is meant to stay the same for all of them. What changes is the vocabulary, the sources and the data.
import { useSyncExternalStore } from 'react';

type Label = 'Internal' | 'Confidential' | 'Personal data' | 'Restricted' | 'Health data' | 'Export controlled';
export type Table = [found: string, recognizedAs: string, records: number, fields: number, lastChange: string, label: Label];
export type Source = { name: string; kind: string; tables: Table[] };
export type Profile = {
  id: string; company: string; sponsor: [name: string, title: string];
  item: { one: string; many: string; desks: string[] }; question: string;
  /** The names this company gives to three figures the platform counts from its imported work: the wait for a first team, work sent to the wrong team, and the time to sort one. */ watch: [wait: string, wrong: string, sorting: string]; sensitive: string; boundary: string;
  sources: Source[]; gold: [table: string, answers: string, owner: string, from: string, tests: string, ready: boolean][];
};
const files = (item: string): Source => ({ name: 'Spreadsheet exports', kind: 'CSV upload, checked by a person', tables: [[`${item}-export.csv`, 'Work to sort', 110, 8, 'Today', 'Internal']] });

export const PROFILES: Profile[] = [
  { id: 'insurer', company: 'Harbor Mutual Insurance',
    sponsor: ['Dana Whitfield', 'Chief Claims Officer'],
    item: { one: 'claim', many: 'claims', desks: ['Auto', 'Property', 'Injury', 'Special investigations'] }, question: 'Should we fund assisted claim triage, so that an adjuster checks a proposed desk instead of reading every first notice?',
    watch: ['From notice to desk', 'Claims sent to the wrong desk', 'Time to sort a claim'],
    sensitive: 'Medical records, bank details and files in litigation', boundary: 'A claim in litigation or with medical records is restricted on arrival and never reaches a model.',
    sources: [
      { name: 'Claims system', kind: 'Core system, change capture', tables: [['claim', 'Claim', 186_000, 64, '4 s ago', 'Confidential'], ['claim_note', 'Adjuster note', 912_000, 9, '4 s ago', 'Restricted'], ['claimant', 'Person', 201_400, 28, '1 min ago', 'Personal data'], ['desk', 'Desk', 22, 6, 'Oct 3', 'Internal']] },
      { name: 'Policy administration', kind: 'Core system, nightly extract', tables: [['product', 'Insurance product', 38, 21, 'Nov 30', 'Internal'], ['policy', 'Policy in force', 418_000, 52, 'Last night', 'Confidential'], ['coverage', 'Coverage', 1_240_000, 17, 'Last night', 'Internal']] },
      { name: 'Premium billing', kind: 'Database replica', tables: [['invoice', 'Premium invoice', 2_960_000, 31, '6 min ago', 'Confidential'], ['payment', 'Payment', 2_870_000, 19, '6 min ago', 'Personal data']] },
      { name: 'Agency portal', kind: 'SaaS API, managed connector', tables: [['quote', 'Quote', 734_000, 44, '22 min ago', 'Confidential'], ['agency', 'Agency', 1_180, 23, 'Yesterday', 'Internal'], ['submission', 'New business', 96_400, 37, '22 min ago', 'Confidential']] },
      { name: 'Claims guidelines and policy forms', kind: 'Document library', tables: [['document', 'Guideline or form', 1_420, 12, 'Dec 19', 'Internal'], ['passage', 'Passage', 38_600, 5, 'Dec 19', 'Internal']] }, files('claims')],
    gold: [['triage_baseline', 'How long does it take to get a claim to the right desk?', 'Dana Whitfield', 'claim, desk', '6 of 6', true], ['handling_cost_by_line', 'What does a claim cost to handle, by line of business?', 'Dana Whitfield', 'claim, policy, invoice', '5 of 5', true], ['agency_loss_ratio', 'Which agencies bring business that pays?', 'Luis Ortega', 'policy, claim, agency', '4 of 6', false], ['agent_evaluation_set', 'Which claims test an agent fairly?', 'Priya Nair', 'claim', '3 of 3', true]] },
  { id: 'health', company: 'Cedar Valley Health',
    sponsor: ['Dr. Renee Calloway', 'Chief Revenue Officer'],
    item: { one: 'prior authorization', many: 'prior authorizations', desks: ['Imaging', 'Surgery', 'Pharmacy', 'Behavioral health'] }, question: 'Should we fund assisted sorting of prior authorizations, so that staff check a proposed team instead of reading every request?',
    watch: ['From request to team', 'Requests sent to the wrong team', 'Time to sort a request'],
    sensitive: 'Patient health records and insurance identifiers', boundary: 'Anything that names a patient is health data on arrival. Behavioral health notes are restricted and never reach a model.',
    sources: [
      { name: 'Authorization work queue', kind: 'Health record system, change capture', tables: [['auth_request', 'Prior authorization', 310_000, 58, '9 s ago', 'Health data'], ['auth_note', 'Clinical note', 1_480_000, 8, '9 s ago', 'Restricted'], ['patient', 'Person', 1_120_000, 46, '1 min ago', 'Health data'], ['team', 'Team', 31, 6, 'Sep 12', 'Internal']] },
      { name: 'Service and price list', kind: 'Finance system, nightly extract', tables: [['service', 'Procedure or service', 21_400, 26, 'Last night', 'Internal'], ['service_line', 'Service line', 44, 9, 'Aug 1', 'Internal']] },
      { name: 'Patient and insurer billing', kind: 'Database replica', tables: [['claim', 'Bill to an insurer', 4_300_000, 72, '4 min ago', 'Health data'], ['remittance', 'Payment or denial', 3_950_000, 33, '4 min ago', 'Health data']] },
      { name: 'Insurer contracts and referrals', kind: 'SaaS API, managed connector', tables: [['payer_contract', 'Insurer contract', 212, 41, 'Nov 14', 'Confidential'], ['referral', 'Referral', 860_000, 29, '31 min ago', 'Health data']] },
      { name: 'Insurer rules and clinical policies', kind: 'Document library', tables: [['document', 'Rule or policy', 6_900, 12, 'Dec 22', 'Internal'], ['passage', 'Passage', 204_000, 5, 'Dec 22', 'Internal']] }, files('authorizations')],
    gold: [['triage_baseline', 'How long does a request wait before the right team has it?', 'Dr. Renee Calloway', 'auth_request, team', '6 of 6', true], ['denials_by_reason', 'Which denials could have been prevented?', 'Dr. Renee Calloway', 'claim, remittance', '5 of 5', true], ['margin_by_service_line', 'Which service lines earn their keep?', 'Marcus Hale', 'service, claim, payer_contract', '3 of 6', false], ['agent_evaluation_set', 'Which requests test an agent fairly?', 'Ines Duarte', 'auth_request', '3 of 3', true]] },
  { id: 'cpg', company: 'Brightwell Foods',
    sponsor: ['Tomas Lindqvist', 'VP Finance, Order to Cash'],
    item: { one: 'retailer deduction', many: 'retailer deductions', desks: ['Promotions', 'Shortages', 'Pricing', 'Compliance fines'] }, question: 'Should we fund assisted sorting of retailer deductions, so that an analyst checks a proposed team instead of opening every remittance?',
    watch: ['From deduction to team', 'Deductions sent to the wrong team', 'Time to sort a deduction'],
    sensitive: 'Retailer contracts, net prices and promotion plans', boundary: 'Contract terms and net prices are confidential on arrival, and one retailer\'s terms are never shown beside another\'s.',
    sources: [
      { name: 'Deductions workbench', kind: 'Finance system, change capture', tables: [['deduction', 'Retailer deduction', 142_000, 39, '12 s ago', 'Confidential'], ['backup_document', 'Retailer backup', 388_000, 11, '12 s ago', 'Confidential'], ['team', 'Team', 14, 6, 'Jul 7', 'Internal']] },
      { name: 'Product master', kind: 'Planning system, nightly extract', tables: [['item', 'Product', 2_860, 48, 'Last night', 'Internal'], ['price_list', 'List price', 31_200, 14, 'Last night', 'Confidential'], ['promotion', 'Promotion', 9_400, 27, 'Yesterday', 'Confidential']] },
      { name: 'Customer invoicing', kind: 'Database replica', tables: [['invoice', 'Invoice', 1_240_000, 36, '3 min ago', 'Confidential'], ['remittance', 'Payment', 1_190_000, 22, '3 min ago', 'Confidential']] },
      { name: 'Orders and store sales', kind: 'Retailer feeds, managed connector', tables: [['order', 'Order', 2_050_000, 33, 'Last night', 'Internal'], ['store_sales', 'Sales at the till', 96_000_000, 12, 'Last night', 'Confidential'], ['retailer', 'Retailer', 42, 25, 'Nov 2', 'Internal']] },
      { name: 'Retailer rule books and trade terms', kind: 'Document library', tables: [['document', 'Rule book or agreement', 980, 12, 'Dec 11', 'Confidential'], ['passage', 'Passage', 27_400, 5, 'Dec 11', 'Confidential']] }, files('deductions')],
    gold: [['triage_baseline', 'How long before the right team sees a deduction?', 'Tomas Lindqvist', 'deduction, team', '6 of 6', true], ['recoverable_by_retailer', 'Where is money being given away?', 'Tomas Lindqvist', 'deduction, invoice, promotion', '5 of 5', true], ['promotion_return', 'Which promotions paid for themselves?', 'Aisha Rahman', 'promotion, store_sales, invoice', '2 of 6', false], ['agent_evaluation_set', 'Which deductions test an agent fairly?', 'Owen Park', 'deduction', '3 of 3', true]] },
  { id: 'manufacturing', company: 'Kestrel Precision Group',
    sponsor: ['Katrin Vogel', 'SVP Global Quality and Operations'],
    item: { one: 'quality report', many: 'quality reports', desks: ['Machining', 'Supplier quality', 'Design engineering', 'Customer returns'] }, question: 'Should we fund assisted sorting of quality reports, so that an engineer checks a proposed team instead of reading every report?',
    watch: ['From report to team', 'Reports sent to the wrong team', 'Time to sort a report'],
    sensitive: 'Export-controlled drawings and customer specifications', boundary: 'Export-controlled drawings stay in their country and never reach a model. Each plant\'s data is stored in its own region.',
    sources: [
      { name: 'Quality management system', kind: 'One per region, change capture', tables: [['nonconformance', 'Quality report', 74_000, 61, '7 s ago', 'Confidential'], ['inspection', 'Measurement', 18_600_000, 14, '7 s ago', 'Internal'], ['attachment', 'Drawing or photo', 231_000, 9, '2 min ago', 'Export controlled'], ['team', 'Team', 58, 6, 'Jun 20', 'Internal']] },
      { name: 'Part and service catalog', kind: 'Engineering system, nightly extract', tables: [['part', 'Part', 48_300, 55, 'Last night', 'Export controlled'], ['routing', 'How it is made', 211_000, 18, 'Last night', 'Confidential'], ['service_contract', 'Service contract', 640, 24, 'Nov 28', 'Confidential']] },
      { name: 'Customer invoicing', kind: 'Finance system, one per country', tables: [['invoice', 'Invoice', 388_000, 42, '5 min ago', 'Confidential'], ['credit_note', 'Credit for a return', 9_700, 21, '1 hr ago', 'Confidential']] },
      { name: 'Quotes and orders', kind: 'SaaS API, managed connector', tables: [['quote', 'Quote', 61_000, 47, '18 min ago', 'Confidential'], ['order', 'Order', 143_000, 38, '18 min ago', 'Confidential'], ['customer', 'Customer', 1_320, 29, 'Yesterday', 'Internal']] },
      { name: 'Work instructions and specifications', kind: 'Document library, one per region', tables: [['document', 'Instruction or specification', 23_800, 12, 'Dec 20', 'Confidential'], ['passage', 'Passage', 612_000, 5, 'Dec 20', 'Confidential']] }, files('quality-reports')],
    gold: [['triage_baseline', 'How long before the right team has a quality report?', 'Katrin Vogel', 'nonconformance, team', '6 of 6', true], ['cost_of_poor_quality', 'What do scrap, rework and returns cost, by plant?', 'Katrin Vogel', 'nonconformance, part, credit_note', '5 of 5', true], ['supplier_scorecard', 'Which suppliers cause the most trouble?', 'Hiro Tanaka', 'nonconformance, inspection, part', '4 of 6', false], ['agent_evaluation_set', 'Which reports test an agent fairly?', 'Elena Rossi', 'nonconformance', '3 of 3', true]] },
];

const KEY = 'platform.profile', listeners = new Set<() => void>();
const current = () => { try { return localStorage.getItem(KEY) ?? PROFILES[0]!.id; } catch { return PROFILES[0]!.id; } };
export const currentProfile = () => PROFILES.find(p => p.id === current()) ?? PROFILES[0]!;
export const chooseProfile = (id: string) => { localStorage.setItem(KEY, id); for (const l of listeners) l(); };
/** The market whose vocabulary and data the pages show. It changes nothing in the platform. */
export function useProfile(): Profile {
  const id = useSyncExternalStore(l => { listeners.add(l); return () => listeners.delete(l); }, current);
  return PROFILES.find(p => p.id === id) ?? PROFILES[0]!;
}
