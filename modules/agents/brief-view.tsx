// One weekly brief as a person reads it: the model's two sentences under a plain label, and the sections, each written from the figures the run saved. Used by the Agents page and by the Executive page.
import { REASONS, when } from '../../apps/web/src/ui.tsx';
import { sectionsOf } from './brief-text.ts';
import type { BriefT } from './contract.ts';
import './brief.css';

/** The newest run that read its figures and ended, with or without two sentences from the model. */
export const newestBrief = (items: BriefT[] | undefined) => items?.find(b => b.figures && (b.summary || b.reason));
export const title = (slug: string) => { const s = slug.replace(/-/g, ' ').replace(/\bpnl\b/, 'P&L'); return s[0]!.toUpperCase() + s.slice(1); };
export function BriefView({ b }: { b: BriefT }) {
  if (!b.figures) return null;
  return <div className="ag-brief">
    {b.summary && <p className="ag-brief-said"><small>The model's reply</small>{b.summary}</p>}
    {b.reason && <p className="ag-brief-said"><small>No reply from the model</small>{REASONS[b.reason] ?? b.reason}</p>}
    <div className="ag-brief-sections">{sectionsOf(b.figures).map(s => <div key={s.heading}><h3>{s.heading}</h3><ul>{s.lines.map(l => <li key={l}>{l}</li>)}</ul></div>)}</div>
    <small className="ag-brief-foot">{b.agent ? `${title(b.agent.name)} v${b.agent.version} · ` : ''}{when(b.createdAt)} · started by {b.startedBy}</small></div>;
}
