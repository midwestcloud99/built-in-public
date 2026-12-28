// The views of the initiatives page: a list, a timeline, a calendar. Dates, cost and payback are the proposer's estimates, and every view says so.
import { useState } from 'react';
import type { InitiativeT, RunT } from '../../../packages/contracts/index.ts';
import { Link } from './ui.tsx';

/** A date without a time is a day in no time zone, so it is counted in UTC and never shifts with the reader's clock. */
const utc = (date: string) => Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10));
const addMonths = (ms: number, n: number) => { const d = new Date(ms), last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n + 1, 0)).getUTCDate(); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, Math.min(d.getUTCDate(), last)); };
const show = (ms: number, options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' }) => new Date(ms).toLocaleDateString('en-US', { timeZone: 'UTC', ...options });
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const today = () => { const n = new Date(); return Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()); };

export const money = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
/** The day it is expected to have paid for itself: so many months after the work is due. */
export const payback = (i: InitiativeT) => i.targetDate && i.roiMonths ? addMonths(utc(i.targetDate), i.roiMonths) : null;
const months = (n: number) => `${n} ${n === 1 ? 'month' : 'months'}`;

export function Plan({ i }: { i: InitiativeT }) {
  const back = payback(i);
  return <dl className="plan">
    <div><dt>Owner</dt><dd>{i.owner}</dd></div>
    <div><dt>Hard cost</dt><dd>{i.hardCostCents === null ? <span className="empty">Not estimated</span> : money(i.hardCostCents)}</dd></div>
    <div><dt>Pays back</dt><dd>{i.roiMonths === null ? <span className="empty">Not estimated</span> : <>{months(i.roiMonths)} after delivery{back !== null && <span className="sub">{show(back, { month: 'short', year: 'numeric' })}</span>}</>}</dd></div>
    <div><dt>Planned</dt><dd>{i.startDate || i.targetDate ? <>{i.startDate ? show(utc(i.startDate)) : 'No start'} to {i.targetDate ? show(utc(i.targetDate)) : 'no end'}</> : <span className="empty">No dates</span>}</dd></div>
  </dl>;
}

export function Summary({ items }: { items: InitiativeT[] }) {
  const costed = items.filter(i => i.hardCostCents !== null), total = costed.reduce((n, i) => n + i.hardCostCents!, 0), backs = items.map(payback).filter(b => b !== null).sort((a, b) => a - b);
  return <div className="tiles">
    <div><span>Initiatives</span><strong>{items.length}</strong><small>{items.filter(i => i.status === 'approved').length} approved, {items.filter(i => i.status === 'proposed').length} waiting</small></div>
    <div><span>Hard cost, estimated</span><strong>{costed.length ? money(total) : 'None'}</strong><small>{costed.length} of {items.length} have an estimate</small></div>
    <div><span>First payback, estimated</span><strong>{backs.length ? show(backs[0]!, { month: 'short', year: 'numeric' }) : 'None'}</strong><small>{backs.length ? `Last: ${show(backs.at(-1)!, { month: 'short', year: 'numeric' })}` : 'No initiative has dates and a payback time'}</small></div>
    <div><span>Owners</span><strong>{new Set(items.map(i => i.owner)).size}</strong><small>{[...new Set(items.map(i => i.owner))].slice(0, 3).join(', ')}</small></div>
  </div>;
}

export function Timeline({ items }: { items: InitiativeT[] }) {
  const dated = items.filter(i => i.startDate && i.targetDate).sort((a, b) => utc(a.startDate!) - utc(b.startDate!)), rest = items.filter(i => !dated.includes(i));
  if (!dated.length) return <p className="empty">No initiative has a start and a target date yet, so there is nothing to draw.</p>;
  const first = new Date(Math.min(...dated.map(i => utc(i.startDate!)))), last = new Date(Math.max(...dated.map(i => payback(i) ?? utc(i.targetDate!))));
  const from = Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1), to = Date.UTC(last.getUTCFullYear(), last.getUTCMonth() + 1, 1), span = to - from;
  const at = (ms: number) => `${((ms - from) / span) * 100}%`, ticks: number[] = []; for (let m = from; m < to; m = addMonths(m, 1)) ticks.push(m);
  const now = today(), step = Math.ceil(ticks.length / 14);
  return <div className="gantt">
    <div className="gantt-row gantt-head"><div /><div className="gantt-track">{ticks.map((m, n) => <span key={m} className="gantt-tick" style={{ left: at(m) }}>{n % step === 0 && show(m, new Date(m).getUTCMonth() === 0 || n === 0 ? { month: 'short', year: 'numeric' } : { month: 'short' })}</span>)}</div></div>
    {dated.map(i => { const start = utc(i.startDate!), end = utc(i.targetDate!) + 86_400_000, back = payback(i);
      return <div className="gantt-row" key={i.id}><div className="gantt-name"><strong>{i.title}</strong><span className="sub">{i.owner}{i.hardCostCents !== null && `, ${money(i.hardCostCents)}`}</span></div>
        <div className="gantt-track">{ticks.map(m => <i key={m} className="gantt-line" style={{ left: at(m) }} />)}
          {now >= from && now < to && <i className="gantt-now" style={{ left: at(now) }} />}
          <span className={`gantt-bar ${i.status}`} style={{ left: at(start), width: `${((end - start) / span) * 100}%` }} title={`${show(start)} to ${show(utc(i.targetDate!))}`}><span className="sr">{i.status === 'approved' ? 'Approved' : 'Waiting for approval'}. Planned {show(start)} to {show(utc(i.targetDate!))}.</span></span>
          {back !== null && <><i className="gantt-wait" style={{ left: at(end), width: `${((back - end) / span) * 100}%` }} /><span className="gantt-back" style={{ left: at(back) }} title={`Estimated payback: ${show(back)}`}><span className="sr">Estimated payback {show(back)}.</span></span></>}
        </div></div>; })}
    <p className="legend"><span><i className="key approved" />Approved, planned work</span><span><i className="key proposed" />Waiting for approval</span><span><i className="key back" />Estimated payback</span>{now >= from && now < to && <span><i className="key now" />Today</span>}</p>
    {!!rest.length && <p className="empty">Not drawn, because they have no start or target date: {rest.map(i => i.title).join(', ')}.</p>}
  </div>;
}

type Entry = { key: string; kind: 'start' | 'due' | 'back' | 'run'; text: string; to?: string };
export function Calendar({ items, runs }: { items: InitiativeT[]; runs: RunT[] }) {
  const days = new Map<string, Entry[]>(), add = (date: string, e: Entry) => { days.set(date, [...(days.get(date) ?? []), e]); };
  for (const i of items) {
    if (i.startDate) add(i.startDate, { key: `s${i.id}`, kind: 'start', text: `Starts: ${i.title}` });
    if (i.targetDate) add(i.targetDate, { key: `d${i.id}`, kind: 'due', text: `Due: ${i.title}` });
    const back = payback(i); if (back !== null) add(iso(back), { key: `b${i.id}`, kind: 'back', text: `Payback, estimated: ${i.title}` });
  }
  // A run happened at a moment, so it is put on the reader's own day.
  for (const r of runs) { const d = new Date(r.createdAt); add(iso(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())), { key: r.id, kind: 'run', text: `Run ${r.status}: ${r.initiativeTitle}`, to: `/platform/runs/${r.id}` }); }
  const now = today(), [month, setMonth] = useState(() => { const d = new Date(now); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); });
  const lead = new Date(month).getUTCDay(), length = new Date(addMonths(month, 1) - 86_400_000).getUTCDate(), cells = Array.from({ length: Math.ceil((lead + length) / 7) * 7 }, (_, n) => n - lead + 1);
  const busy = [...days.keys()].sort(), prefix = iso(month).slice(0, 7), nextBusy = busy.find(d => d.slice(0, 7) > prefix), lastBusy = busy.findLast(d => d.slice(0, 7) < prefix);
  const jump = (date: string) => setMonth(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, 1));
  return <div className="calendar">
    <div className="calendar-head"><button onClick={() => setMonth(m => addMonths(m, -1))} aria-label="Month before">‹</button><h3 aria-live="polite">{show(month, { month: 'long', year: 'numeric' })}</h3><button onClick={() => setMonth(m => addMonths(m, 1))} aria-label="Month after">›</button>
      <button onClick={() => jump(iso(now))}>Today</button>{lastBusy && <button onClick={() => jump(lastBusy)}>Earlier entries</button>}{nextBusy && <button onClick={() => jump(nextBusy)}>Later entries</button>}</div>
    <div className="calendar-grid" role="grid">{['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => <div key={d} className="calendar-day-name" role="columnheader">{d}</div>)}
      {cells.map((n, at) => { const inside = n >= 1 && n <= length, date = inside ? `${prefix}-${String(n).padStart(2, '0')}` : '', list = days.get(date) ?? [];
        return <div key={at} role="gridcell" className={`calendar-cell${inside ? '' : ' outside'}${date === iso(now) ? ' today' : ''}`}>{inside && <span className="calendar-n">{n}</span>}
          {list.map(e => <span key={e.key} className={`calendar-entry ${e.kind}`}>{e.to ? <Link to={e.to}>{e.text}</Link> : e.text}</span>)}</div>; })}</div>
    {!busy.some(d => d.slice(0, 7) === prefix) && <p className="empty">Nothing is planned or was run in this month.</p>}
    <p className="legend"><span><i className="key approved" />Start</span><span><i className="key due" />Due</span><span><i className="key back" />Estimated payback</span><span><i className="key run" />Run</span></p>
  </div>;
}

export const VIEWS = [['list', 'List'], ['timeline', 'Timeline'], ['calendar', 'Calendar'], ['runs', 'Runs']] as const;
export type View = typeof VIEWS[number][0];
export function Views({ view, set, counts }: { view: View; set: (v: View) => void; counts: Partial<Record<View, number>> }) {
  return <div className="views" role="group" aria-label="View">{VIEWS.map(([id, name]) => <button key={id} aria-pressed={view === id} onClick={() => set(id)}>{name}{counts[id] !== undefined && <span className="count">{counts[id]}</span>}</button>)}</div>;
}
