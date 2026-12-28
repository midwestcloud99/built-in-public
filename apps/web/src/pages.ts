// The names of the modules, the sentences each one is introduced with, and the title of each page. The portal shows them, and the public copy (scripts/snapshot.ts) writes them into
// the file of each page, for a reader that runs no script. Nothing here needs a browser.
import type { ModuleName } from '../../../packages/contracts/index.ts';

export const SITE = 'Enterprise AI Platform';
export const MODULES = [
  ['executive', 'Executive Management', 'Funding decisions, ownership, and measured value.'],
  ['data', 'Data Platform', 'Source records, quality checks, and lineage.'],
  ['knowledge', 'Knowledge Platform', 'Permission-aware search with cited answers.'],
  ['ai-infrastructure', 'AI Infrastructure', 'Model access, budgets, and provider failure handling.'],
  ['agents', 'Agent Platform', 'Bounded agents, tool permissions, and human approval.'],
  ['engineering', 'Engineering & DevOps', 'Release approval, API changes, and what going back takes.'],
  ['governance', 'Administration & Governance', 'People, agents, policies, and access reviews.'],
] as const;
/** What was built and why, in two sentences, for someone who opens one page only. */
export const BUILT: Record<ModuleName, string> = {
  "executive": "A sponsor's dashboard of the funded AI initiatives: cost, payback, decisions waiting, and figures counted from the platform's own records. An AI programme is funded or stopped on evidence, so that evidence belongs on one page.",
  "data": "Files from several source systems land exactly as received, are cleaned, and become one record per party. An uncertain match waits for a second person, because nothing downstream is more trustworthy than its input.",
  "knowledge": "A library of procedures with a search that returns only the passages the asker may read, quoted with their source. An answer that cannot be checked is no use at work, and a restricted document has to stay restricted.",
  "ai-infrastructure": "One gateway in front of every model: approved models, data labels, inspection for secrets and planted instructions, a monthly budget, and a router that picks the cheapest model that fits. Cost and exposure are controlled in one place, not in every caller.",
  "agents": "Four agents sort work, answer from the library, recommend record matches and write the weekly brief, on request or on a schedule. Each stays inside the tools and models it was granted, and a person approves every change, which is what makes an agent safe to switch on.",
  "engineering": "A release record with its evidence: type check, build, tests and a contract check, approved by a second person, with the way back written down. A platform like this changes every week, so every change has to be provable.",
  "governance": "Roles, policy versions, approvals, a decision log, and agent security with honey tokens. Who may do what is decided in one place, every decision is on record, and each sensitive change takes a second person."
};
/** In the order the story goes through them. */
export const STORY: { slug: ModuleName; proves: string; step: string }[] = [
  { slug: 'executive', step: 'Fund it', proves: 'Money follows evidence: a case is funded on stated assumptions and scaled only on measured results.' },
  { slug: 'data', step: 'Trust the input', proves: 'Every imported row is accounted for: accepted, marked a duplicate, or set aside with a reason.' },
  { slug: 'knowledge', step: 'Answer from sources', proves: 'People get answers only from documents they may read, each quoted with its source.' },
  { slug: 'ai-infrastructure', step: 'Control the models', proves: 'Every model request passes through one gateway, with an approved model, a budget and a record.' },
  { slug: 'agents', step: 'Let an agent act', proves: 'An agent works only inside its limits, and a person approves each change before it is recorded.' },
  { slug: 'engineering', step: 'Release it safely', proves: 'A new version is checked against its callers and approved on evidence by a second person.' },
  { slug: 'governance', step: 'Keep it accountable', proves: 'Policy decides who may do what, and nobody approves their own work.' },
];

/** The module whose page an address is. The start page shows the first module, but it is not that module's address. */
export const moduleAt = (path: string) => MODULES.find(m => path === `/platform/modules/${m[0]}`);
/** The other pages the public copy has a file for. Only the copy names them in its titles: these are the titles its files were written with. */
export const COPY_TITLES: Record<string, string> = { '/': `${SITE}: seven working modules, read-only copy`, '/platform': `Initiatives and runs | ${SITE}`, '/platform/decisions': `Access decisions | ${SITE}` };
/** What the tab is called at an address: the module, or the name of the platform. */
export const titleOf = (path: string, copy = false) => { const m = moduleAt(path); return m ? `${m[1]} | ${SITE}` : (copy && COPY_TITLES[path]) || SITE; };
