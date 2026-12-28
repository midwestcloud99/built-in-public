// The strip above every module: where it is in the platform's one fictional story, and the icons of the menu.
import { InfraPill } from './infra-pill.tsx';
import type { ReactNode } from 'react';
import type { ModuleName } from '../../../packages/contracts/index.ts';
import { Link } from './ui.tsx';

const path = (d: string) => <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;
export const ICONS: Record<string, ReactNode> = {
  executive: path('M4 20V10M10 20V4M16 20v-7M21 20H3'),
  data: path('M4 6c0-1.700 3.600-3 8-3s8 1.300 8 3-3.600 3-8 3-8-1.300-8-3zM4 6v6c0 1.700 3.600 3 8 3s8-1.300 8-3V6M4 12v6c0 1.700 3.600 3 8 3s8-1.300 8-3v-6'),
  knowledge: path('M4 5a2 2 0 012-2h13v16H6a2 2 0 00-2 2zM4 21V5M8 7h7M8 11h5'),
  'ai-infrastructure': path('M7 7h10v10H7zM10 10h4v4h-4zM9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4'),
  agents: path('M5 9h14v10H5zM12 9V5M12 5a1 1 0 100-2 1 1 0 000 2zM9 13v2M15 13v2M2 13v3M22 13v3'),
  engineering: path('M6 3v12M6 15a3 3 0 100 6 3 3 0 000-6zM18 3a3 3 0 100 6 3 3 0 000-6zM18 9c0 4-4 5-9 6'),
  governance: path('M12 3v18M5 7h14M5 7l-3 7a3.500 3.500 0 007 0zM19 7l-3 7a3.500 3.500 0 007 0zM8 21h8'),
};

/** What was built and why, in two sentences, for someone who opens one page only. */
const BUILT: Record<ModuleName, string> = {
  "executive": "A sponsor's dashboard of the funded AI initiatives: cost, payback, decisions waiting, and figures counted from the platform's own records. An AI programme is funded or stopped on evidence, so that evidence belongs on one page.",
  "data": "Files from several source systems land exactly as received, are cleaned, and become one record per party. An uncertain match waits for a second person, because nothing downstream is more trustworthy than its input.",
  "knowledge": "A library of procedures with a search that returns only the passages the asker may read, quoted with their source. An answer that cannot be checked is no use at work, and a restricted document has to stay restricted.",
  "ai-infrastructure": "One gateway in front of every model: approved models, data labels, inspection for secrets and planted instructions, a monthly budget, and a router that picks the cheapest model that fits. Cost and exposure are controlled in one place, not in every caller.",
  "agents": "Four agents sort work, answer from the library, recommend record matches and write the weekly brief, on request or on a schedule. Each stays inside the tools and models it was granted, and a person approves every change, which is what makes an agent safe to switch on.",
  "engineering": "A release record with its evidence: type check, build, tests and a contract check, approved by a second person, with the way back written down. A platform like this changes every week, so every change has to be provable.",
  "governance": "Roles, policy versions, approvals, a decision log, and agent security with honey tokens. Who may do what is decided in one place, every decision is on record, and each sensitive change takes a second person."
};
/** In the order the story goes through them. */
const STORY: { slug: ModuleName; proves: string; step: string }[] = [
  { slug: 'executive', step: 'Fund it', proves: 'Money follows evidence: a case is funded on stated assumptions and scaled only on measured results.' },
  { slug: 'data', step: 'Trust the input', proves: 'Every imported row is accounted for: accepted, marked a duplicate, or set aside with a reason.' },
  { slug: 'knowledge', step: 'Answer from sources', proves: 'People get answers only from documents they may read, each quoted with its source.' },
  { slug: 'ai-infrastructure', step: 'Control the models', proves: 'Every model request passes through one gateway, with an approved model, a budget and a record.' },
  { slug: 'agents', step: 'Let an agent act', proves: 'An agent works only inside its limits, and a person approves each change before it is recorded.' },
  { slug: 'engineering', step: 'Release it safely', proves: 'A new version is checked against its callers and approved on evidence by a second person.' },
  { slug: 'governance', step: 'Keep it accountable', proves: 'Policy decides who may do what, and nobody approves their own work.' },
];

/** Above every module: which step of the story this is, what it is there to prove, and the way to the next. */
export function StoryStrip({ slug }: { slug: ModuleName }) {
  const at = STORY.findIndex(m => m.slug === slug), m = STORY[at]; if (!m) return null;
  const before = STORY[at - 1], after = STORY[at + 1];
  return <aside className="strip" aria-label="Where this is in the story"><span className="strip-step">Project {at + 1} of {STORY.length}<strong>{m.step}</strong></span><p><span className="strip-eye">Thesis</span>{m.proves}</p>
    <span className="strip-go"><InfraPill />{before && <Link to={`/platform/modules/${before.slug}`}>‹ {before.step}</Link>}{after && <Link to={`/platform/modules/${after.slug}`}>{after.step} ›</Link>}</span><p className="strip-built"><span className="strip-eye">Approach</span>{BUILT[slug]}</p></aside>;
}
