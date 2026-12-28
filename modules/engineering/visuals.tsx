// Pictures of what is on record. Each one is also text, or has a table beside it with the same facts.
import { useState } from 'react';
import { when } from '../../apps/web/src/ui.tsx';
import type { FindingsT, ReleaseDetailT } from './contract.ts';

type Result = NonNullable<FindingsT['routes']>[number]['result'];
const RESULTS: Record<Result, { mark: string; name: string; short: string }> = {
  breaking: { mark: '✕', name: 'Breaks callers', short: 'break callers' }, not_checked: { mark: '?', name: 'Not checked', short: 'not checked' },
  compatible: { mark: '✓', name: 'Changed, still compatible', short: 'changed safely' }, added: { mark: '+', name: 'New route', short: 'new' }, same: { mark: '', name: 'Unchanged', short: 'unchanged' },
};
const ORDER = Object.keys(RESULTS) as Result[];
const area = (where: string) => { const m = /\/api\/v1\/modules\/([a-z-]+)/.exec(where)?.[1]; return m ? (m[0]!.toUpperCase() + m.slice(1)).replace('-', ' ').replace('Ai ', 'AI ') : 'Shared platform'; };
const Mark = ({ r }: { r: Result }) => <span className={`eng-cell eng-cell-${r}`} aria-hidden="true">{RESULTS[r].mark}</span>;

/** One square for every route, so that what broke is seen against everything that did not. */
export function RouteMap({ routes }: { routes: NonNullable<FindingsT['routes']> }) {
  const [on, setOn] = useState<(typeof routes)[number]>(), areas = [...new Set(routes.map(r => area(r.where)))].sort((a, b) => a.localeCompare(b));
  const used = ORDER.filter(x => routes.some(r => r.result === x)), of = (list: typeof routes, x: Result) => list.filter(r => r.result === x).length;
  return <figure className="eng-map"><figcaption><strong>Every route of the API, one square each</strong></figcaption>
    <ul className="eng-legend">{used.map(x => <li key={x}><Mark r={x} />{RESULTS[x].name}: {of(routes, x)}</li>)}</ul>
    <div className="eng-areas">{areas.map(a => { const mine = routes.filter(r => area(r.where) === a).sort((x, y) => ORDER.indexOf(x.result) - ORDER.indexOf(y.result));
      return <div key={a} className="eng-area"><span className="eng-area-name">{a}<span className="sub">{ORDER.filter(x => of(mine, x)).map(x => `${of(mine, x)} ${RESULTS[x].short}`).join(', ')}</span></span>
        <span className="eng-cells" aria-hidden="true">{mine.map(r => <span key={r.where} className={`eng-hit${on === r ? ' eng-on' : ''}`} onPointerEnter={() => setOn(r)} onClick={() => setOn(r)}><Mark r={r.result} /></span>)}</span></div>; })}</div>
    <p className="eng-tip" aria-hidden="true">{on ? <><strong>{on.where}</strong><br />{RESULTS[on.result].name}</> : 'Point at a square, or tap it, to see its route.'}</p>
    <details><summary>Every route as a table</summary><div className="eng-table"><table><thead><tr><th>Route</th><th>Result</th></tr></thead><tbody>{ORDER.flatMap(x => routes.filter(r => r.result === x)).map(r => <tr key={r.where}><td data-label="Route">{r.where}</td><td data-label="Result">{RESULTS[r.result].name}</td></tr>)}</tbody></table></div></details></figure>;
}

/** What callers were told beside what they may meet now. The same change on several routes is shown once. */
export function Impact({ findings }: { findings: FindingsT['findings'] }) {
  const groups = new Map<string, FindingsT['findings']>();
  for (const f of findings) { const k = JSON.stringify([f.level, f.message, f.values, f.at.replace(/^.*?(: |$)(items\[\]\.)?/, '')]); groups.set(k, [...groups.get(k) ?? [], f]); }
  return <ul className="eng-impact">{[...groups].map(([k, list]) => { const f = list[0]!, v = f.values, request = f.at.startsWith('Request') || f.at.includes('parameter');
    return <li key={k}><p><Mark r={f.level} /><strong>{RESULTS[f.level].name}.</strong> {f.message}</p>
      {v && <div className="eng-values"><div><span className="sub">{request ? 'Still accepted' : 'Callers know'}</span><p>{v.kept.length > 8 ? <span className="eng-value">{v.kept.length} values</span> : v.kept.length ? v.kept.map(x => <span key={x} className="eng-value">{x}</span>) : 'None'}</p></div>
        <div><span className="sub">{request ? 'Refused now' : 'Callers may not know'}</span><p>{v.changed.slice(0, 12).map(x => <span key={x} className="eng-value eng-value-bad">{x}</span>)}{v.changed.length > 12 && ` and ${v.changed.length - 12} more`}</p></div></div>}
      <ul className="eng-places">{list.map(x => <li key={x.where + x.at}><span className="mono">{x.where}</span>{x.at && <span className="sub">{x.at}</span>}</li>)}</ul></li>; })}</ul>;
}

type Step = { state: 'done' | 'waiting' | 'stopped' | 'outside'; title: string; lines: string[] };
const STEP = { done: ['✓', 'Done'], waiting: ['…', 'Waiting'], stopped: ['✕', 'Stopped'], outside: ['–', 'Not done here'] } as const;
/** The path of one release, from its own record. */
export function ReleasePath({ r }: { r: ReleaseDetailT }) {
  const checks = (['tests', 'typecheck', 'build'] as const).map(kind => ({ kind, e: r.evidence.find(e => e.kind === kind && e.current) })), failed = checks.some(c => c.e?.outcome === 'failed'), ready = checks.every(c => c.e?.outcome === 'passed'), others = r.evidence.filter(e => e.kind === 'other' && e.outcome === 'failed').length;
  const steps: Step[] = [
    { state: 'done', title: 'Proposed', lines: [`By ${r.author}`, when(r.createdAt)] },
    { state: ready ? 'done' : failed ? 'stopped' : 'waiting', title: 'Checks reported', lines: [...checks.map(({ kind, e }) => `${kind[0]!.toUpperCase()}${kind.slice(1)}: ${e ? `${e.outcome}${e.passed !== null ? `, ${e.passed} of ${e.passed + e.failed!} that ran${e.skipped ? `, ${e.skipped} skipped` : ''}` : ''}, says ${e.reportedBy}` : 'not reported'}`), ...(others ? [`${others} other ${others === 1 ? 'check' : 'checks'} failed`] : [])] },
    r.status === 'approved' ? { state: 'done', title: 'Approved by someone else', lines: [`By ${r.decidedBy}, who did not work on it`, when(r.decidedAt!)] } : r.status === 'turned_down' ? { state: 'stopped', title: 'Turned down', lines: [`By ${r.decidedBy}`, when(r.decidedAt!)] }
      : { state: 'waiting', title: 'Approval by someone else', lines: ['Nobody has approved it yet'] },
    { state: 'outside', title: 'Deployment', lines: ['This platform deploys nothing', 'No deployment is on record'] },
  ];
  return <figure className="eng-path"><figcaption className="sr">The path of this release</figcaption><ol>{steps.map(s => <li key={s.title} className={`eng-step eng-step-${s.state}`}><span className="eng-dot" aria-hidden="true">{STEP[s.state][0]}</span><strong>{s.title}</strong><span className="eng-state">{STEP[s.state][1]}</span>{s.lines.map(l => <span key={l} className="sub">{l}</span>)}</li>)}</ol></figure>;
}
