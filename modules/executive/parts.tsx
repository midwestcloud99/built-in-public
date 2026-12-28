// Small pieces used across the Executive screen. Every number carries a mark that says what kind of number it is.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from '../../apps/web/src/ui.tsx';
import type { ForecastT, ReviewT } from './contract.ts';
import { UNREADABLE } from './rules.ts';

export const num = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });
/** A real minus sign, and a plus so a gain cannot be mistaken for a total. */
export const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${num(Math.abs(n))}`;
export const Net = ({ value }: { value: number }) => <span className="exec-n">{signed(value)}</span>;
export const dollars = (cents: number) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: cents % 100 ? 2 : 0 });
export const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: 'UTC' });

export type Basis = 'measured' | 'simulated' | 'typed' | 'assumed' | 'none';
const BASIS: Record<Basis, string> = { measured: 'Measured', simulated: 'Simulated', typed: 'Typed by a person', assumed: 'Assumed', none: 'Not measured yet' };
/** The mark's shape says it as well as the word, and the chart uses the same shapes. */
export const Tag = ({ basis, children }: { basis: Basis; children?: ReactNode }) => <span className={`exec-tag exec-${basis}`}>{children ?? BASIS[basis]}</span>;
export const Sources = ({ list }: { list: { label: string; path: string }[] }) => <>{list.map((s, i) => <span key={s.label + s.path}>{i > 0 && ', '}<Link to={s.path}>{s.label}</Link></span>)}</>;

type Point = { volume: number; net: number; mark: 'record' | 'plan'; text: string };
/** Net hours for every monthly volume. One straight line, because every eligible case saves the same time and running it costs the same. */
export function VolumeChart({ forecast: f, planned, recorded }: { forecast: ForecastT; planned: number; recorded: number }) {
  const box = useRef<HTMLDivElement>(null), [width, setWidth] = useState(0), [at, setAt] = useState<number>();
  useEffect(() => { const o = new ResizeObserver(e => setWidth(Math.round(e[0]!.contentRect.width))); o.observe(box.current!); return () => o.disconnect(); }, []);
  const run = f.chosen.operatingHours, even = f.breakEvenVolume, top = Math.max(1, planned, recorded, even !== null && even < planned * 50 ? even : 0) * 1.12;
  const slope = planned > 0 ? f.chosen.grossHours / planned : 0, net = (v: number) => slope * v - run;
  const H = 270, L = 46, R = 12, T = 26, B = 30, low = Math.min(net(0), net(top), 0), high = Math.max(net(0), net(top), 0), pad = (high - low || 1) * 0.08, y = (h: number) => T + (high + pad - h) / (high - low + 2 * pad) * (H - T - B), x = (v: number) => L + v / top * (width - L - R);
  const onRecord: Point = { volume: recorded, net: f.atRecordedVolume.netHours, mark: 'record', text: 'At the volume on record' }, assumed: Point = { volume: planned, net: f.chosen.netHours, mark: 'plan', text: 'At the assumed volume' };
  // Two marks on nearly the same spot would hide each other, so they become one.
  const points = Math.abs(x(planned) - x(recorded)) < 20 ? [assumed] : [onRecord, assumed];
  const step = 10 ** Math.floor(Math.log10(top / 3)), tick = [1, 2, 5, 10].map(m => m * step).find(s => top / s <= (width < 420 ? 4 : 6))!, ticks = Array.from({ length: Math.floor(top / tick) + 1 }, (_, i) => i * tick);
  const hours = [low, 0, high].filter((h, i, all) => all.findIndex(g => Math.abs(y(g) - y(h)) < 18) === i), shown = at === undefined ? undefined : Math.min(at, Math.floor(top));
  return <div className="exec-chart" ref={box}>{width > 0 && <svg width={width} height={H} role="img" aria-label={`Forecast net hours a month by volume. ${points.map(p => `${p.text}, ${num(p.volume)} cases: ${signed(p.net)} hours`).join('. ')}. ${even === null ? 'No volume gives a gain.' : `It frees more hours than it uses from ${num(even)} cases.`}`}
    onPointerMove={e => { const b = e.currentTarget.getBoundingClientRect(); setAt(Math.max(0, Math.round((e.clientX - b.left - L) / (width - L - R) * top))); }} onPointerLeave={() => setAt(undefined)}>
    <rect className="exec-loss" x={L} y={y(0)} width={width - L - R} height={H - B - y(0)} /><text className="exec-zone" x={width - R - 6} y={H - B - 8} textAnchor="end">Costs more hours than it frees</text>
    {hours.map(h => <text key={h} x={L - 8} y={y(h) + 4} textAnchor="end">{signed(Math.round(h))}</text>)}{ticks.map(v => <text key={v} x={x(v)} y={H - 10} textAnchor="middle">{num(v)}</text>)}
    <line className="exec-zero" x1={L} x2={width - R} y1={y(0)} y2={y(0)} /><line className="exec-line" x1={x(0)} y1={y(net(0))} x2={x(top)} y2={y(net(top))} />
    {even !== null && even <= top && <><line className="exec-even" x1={x(even)} x2={x(even)} y1={y(0) - 7} y2={y(0) + 7} /><text className="exec-label" x={x(even) + (x(even) > L + 90 ? -8 : 8)} y={y(0) + (x(even) > L + 90 ? -10 : 20)} textAnchor={x(even) > L + 90 ? 'end' : 'start'}>Gain from {num(even)}</text></>}
    {points.map(p => { const right = x(p.volume) > width * 0.6; return <g key={p.mark}><circle className="exec-dot" cx={x(p.volume)} cy={y(p.net)} r={6} /><text className="exec-label" x={x(p.volume) + (right ? -12 : 12)} y={y(p.net) + (right ? -4 : 5)} textAnchor={right ? 'end' : 'start'}>{p.text}: {signed(p.net)}</text></g>; })}
    {shown !== undefined && <><line className="exec-cross" x1={x(shown)} x2={x(shown)} y1={T - 8} y2={H - B} /><text className="exec-label" x={Math.min(Math.max(x(shown), L + 70), width - R - 70)} y={12} textAnchor="middle">{num(shown)} cases: {signed(Math.round(net(shown) * 10) / 10)} hours</text></>}
  </svg>}</div>;
}

/** Both ways of sorting, on the same held-out cases. Shown even if only one was asked for, because the other is what it has to beat. */
export function Compare({ r }: { r: ReviewT }) {
  const { tests, checks, case: k } = r, rules = tests.conventional_automation, agent = tests.ai_assisted, t = k.content.thresholds;
  if (!rules && !agent) return r.unreadable ? <><h3>Tested on the same cases</h3><p className="exec-none">The test results could not be read just now.</p></> : null;
  const row = (name: string, x: typeof rules, without: string) => <li className={`exec-c-${!x?.counts ? 'not_measured' : x.passed ? 'met' : 'not_met'}`}><span className="exec-check-name">{name}</span><span className="exec-check-result"><strong>{!x?.counts ? STATUS.not_measured : x.passed ? 'Passed' : 'Failed'}</strong></span>
    <span className="exec-wide">{x ? <>{x.mode === 'simulated' && 'Simulated: '}{x.right} of {x.of} in the right queue, {t.correctQueue.needed} needed. {x.personCasesProposed.count} of {x.personCasesProposed.of} cases for a person got a queue, 0 allowed. {x.vagueReturned.count} of {x.vagueReturned.of} vague cases returned, {t.vagueReturned.needed} needed.{x.note && ` ${x.note}`}<span className="sub">{x.about} <Sources list={x.sources} /></span></> : without}</span></li>;
  return <><h3>Tested on the same cases</h3><ul className="exec-checks">{row('Keyword rules', rules, 'Not tested yet.')}{row('Agent', agent, 'No real model has sorted these cases, so nobody knows how well it does.')}</ul>
    {rules?.counts && !rules.passed && !agent?.counts && <p className="sub">{checks.some(c => c.id === 'margin') ? 'Rules that failed are no reason to pick the agent. It has to pass by itself, or neither is chosen.' : 'The agent has not been tested, so it is no replacement either.'}</p>}</>;
}

const STATUS = { met: 'Passed', not_met: 'Failed', not_measured: 'Not measured yet' };
export function Checks({ checks }: { checks: ReviewT['checks'] }) {
  return <ul className="exec-checks">{checks.map(c => <li key={c.id} className={`exec-c-${c.status}`}><span className="exec-check-name">{c.name}<span className="sub">Needed: {c.needed}</span></span>
    <span className="exec-check-result"><strong>{c.note === UNREADABLE ? 'Could not be read' : STATUS[c.status]}</strong>{c.seen && <span className="sub">{c.mode === 'simulated' ? 'Simulated: ' : ''}{c.seen}</span>}{c.note && c.note !== UNREADABLE && <span className="sub">{c.note}</span>}{!!c.sources.length && <span className="sub"><Sources list={c.sources} /></span>}</span></li>)}</ul>;
}
