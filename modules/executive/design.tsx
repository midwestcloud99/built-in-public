// The look of Executive Management as the sponsor's dashboard: the money in and out, the numbers the sponsor watches, the portfolio and the decisions waiting.
// Every figure is read from the platform as the person who is looking. The chosen market profile gives the words only. The tab "Investment cases" is the page of the cases themselves.
import { useState, type FormEvent } from 'react';
import type { ModulePageProps } from '../../apps/web/src/modules.ts';
import { api, type RequestError } from '../../apps/web/src/api.ts';
import { Calendar, money, payback, Timeline } from '../../apps/web/src/portfolio.tsx';
import { useProfile, type Profile } from '../../apps/web/src/profiles.ts';
import { Metric, Card, Link, Problem, REASONS, useLoad } from '../../apps/web/src/ui.tsx';
import type { InitiativeT, Page, SessionT } from '../../packages/contracts/index.ts';
import { BriefView, newestBrief } from '../agents/brief-view.tsx';
import type { BriefT } from '../agents/contract.ts';
import { ExecutivePage } from './page.tsx';
import './design.css';

const k = (x: number) => x >= 1000 ? `$${(x / 1000).toFixed(x % 1000 ? 2 : 1)}M` : `$${Math.round(x)}K`;
const MONTH = 30.4375 * 86_400_000, at = (d: string) => Date.parse(`${d}T00:00:00Z`), label = (t: number, year = false) => new Date(t).toLocaleDateString('en-US', { month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
/** What the owners' own estimates add up to, month by month, in thousands of dollars: the cost spread evenly from start to target, and after the target a benefit that returns the cost in the months the owner gave. Nothing here is measured. */
export function plan(items: InitiativeT[], today = Date.now()) {
  const planned = items.filter(i => i.status === 'approved' && i.hardCostCents !== null && i.startDate && i.targetDate), none = { months: [] as number[], cost: [] as number[], benefit: [] as number[], now: 0, even: null as number | null };
  if (!planned.length) return none;
  const first = new Date(Math.min(...planned.map(i => at(i.startDate!)))), start = Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1), months = Array.from({ length: 25 }, (_, n) => Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + n, 1));
  const spent = (i: InitiativeT, t: number) => i.hardCostCents! / 100_000 * Math.min(1, Math.max(0, (t - at(i.startDate!)) / Math.max(1, at(i.targetDate!) - at(i.startDate!))));
  const gained = (i: InitiativeT, t: number) => i.roiMonths ? i.hardCostCents! / 100_000 / i.roiMonths * Math.max(0, (t - at(i.targetDate!)) / MONTH) : 0;
  const cost = months.map(t => planned.reduce((s, i) => s + spent(i, t), 0)), benefit = months.map(t => planned.reduce((s, i) => s + gained(i, t), 0)), n = months.findIndex((_, x) => x > 0 && benefit[x]! >= cost[x]!);
  // Between the two months where the lines cross.
  const even = n < 0 ? null : n - 1 + (cost[n - 1]! - benefit[n - 1]!) / ((benefit[n]! - benefit[n - 1]!) - (cost[n]! - cost[n - 1]!) || 1);
  return { months, cost, benefit, now: Math.min(24, Math.max(0, (today - start) / MONTH)), even };
}
type Plan = ReturnType<typeof plan>;
const value = (d: number[], x: number) => { const a = Math.floor(x), b = Math.min(d.length - 1, a + 1); return d[a]! + (d[b]! - d[a]!) * (x - a); };

function Chart({ p }: { p: Plan }) {
  if (!p.months.length) return <p className="empty">No approved initiative has a cost and dates yet, so there is nothing to draw.</p>;
  const W = 900, H = 270, L = 58, B = 28, last = p.months.length - 1, top = Math.max(p.cost[last]!, p.benefit[last]!, 1), step = [50, 100, 250, 500, 1000, 2500, 5000].find(s => top / s <= 5) ?? 10_000, max = Math.ceil(top / step) * step;
  const x = (i: number) => L + i * (W - L - 12) / last, y = (v: number) => H - B - v / max * (H - B - 44), points = (d: number[], from: number, to: number) => [[from, value(d, from)], ...d.map((v, i) => [i, v]).filter(([i]) => i! > from && i! < to), [to, value(d, to)]].map(([i, v], n) => `${n ? 'L' : 'M'}${x(i!)},${y(v!)}`).join(' ');
  return <svg className="ex-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Planned spending and benefit, month by month.${p.even === null ? '' : ` The benefit passes the spending in ${label(p.months[Math.floor(p.even)]!, true)}.`}`}>
    {Array.from({ length: max / step + 1 }, (_, n) => n * step).map(v => <g key={v}><line x1={L} x2={W - 12} y1={y(v)} y2={y(v)} className="ex-grid" /><text x={L - 8} y={y(v) + 4} textAnchor="end" className="ex-axis">{k(v)}</text></g>)}
    {p.months.map((m, i) => i % 2 === 0 && <text key={m} x={x(i)} y={H - 8} textAnchor="middle" className="ex-axis">{label(m, i === 0 || new Date(m).getUTCMonth() === 0)}</text>)}
    <rect x={x(p.now)} y={10} width={W - 12 - x(p.now)} height={H - B - 10} className="ex-future" /><text x={x(p.now) + 8} y={24} className="ex-axis">Still to come</text>
    <path d={points(p.cost, 0, p.now)} className="ex-line cost" /><path d={points(p.cost, p.now, last)} className="ex-line cost dash" /><path d={points(p.benefit, 0, p.now)} className="ex-line gain" /><path d={points(p.benefit, p.now, last)} className="ex-line gain dash" />
    {p.even !== null && <><circle cx={x(p.even)} cy={y(value(p.cost, p.even))} r={7} className="ex-even" /><text x={x(p.even) - 12} y={y(value(p.cost, p.even)) - 14} textAnchor="end" className="ex-mark">Pays back: {label(p.months[Math.floor(p.even)]!, true)}</text></>}
    <text x={x(last) - 4} y={y(p.benefit[last]!) + (p.benefit[last]! > p.cost[last]! ? -24 : 22)} textAnchor="end" className="ex-mark gain">Benefit {k(p.benefit[last]!)}</text><text x={x(last) - 4} y={y(p.cost[last]!) + (p.benefit[last]! > p.cost[last]! ? 22 : -12)} textAnchor="end" className="ex-mark cost">Spent {k(p.cost[last]!)}</text></svg>;
}

type Live = { items: InitiativeT[]; approve: (i: InitiativeT) => void; busy: boolean; mine: string };
const day = (d: string | null) => d ? new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '—';
/** The organization's own initiatives, from the platform. */
function Initiatives({ items, approve, busy, mine }: Live) {
  const [view, setView] = useState<'timeline' | 'calendar' | 'list'>('timeline'), waiting = items.filter(i => i.status === 'proposed').length;
  const next = items.filter(i => i.targetDate && i.targetDate >= new Date().toISOString().slice(0, 10)).sort((a, b) => a.targetDate! < b.targetDate! ? -1 : 1)[0], cost = items.reduce((s, i) => s + (i.hardCostCents ?? 0), 0);
  return <><div className="key-numbers ex-keys"><Metric label="Initiatives" value={<>{items.length}</>} detail={<>{items.length - waiting} approved, {waiting} waiting</>} onExplore={() => setView('list')} /><Metric label="Hard cost" value={<>{money(cost)}</>} detail={<>Estimated by each owner</>} onExplore={() => setView('list')} /><Metric label="Next milestone" value={<>{next ? day(next.targetDate).replace(/, \d+$/, '') : 'None'}</>} detail={<>{next ? `${next.title} due` : 'No target date ahead'}</>} onExplore={() => setView('calendar')} /><Metric label="Owners" value={<>{new Set(items.map(i => i.owner)).size}</>} detail={<>One named person each</>} onExplore={() => setView('list')} /></div>
    <div className="views" role="group" aria-label="View">{([['timeline', 'Timeline'], ['calendar', 'Calendar'], ['list', 'List']] as const).map(([id, name]) => <button key={id} aria-pressed={view === id} onClick={() => setView(id)}>{name}</button>)}</div>
    <section className="ex-view">{!items.length ? <p className="empty">No initiative yet.</p> : view === 'timeline' ? <Timeline items={items} /> : view === 'calendar' ? <Calendar items={items} runs={[]} />
      : <div className="ex-table"><table><thead><tr><th>Initiative</th><th>Owner</th><th>Status</th><th className="num">Hard cost</th><th>Start</th><th>Target</th><th>Pays back</th><th>Proposed by</th><th></th></tr></thead>
        <tbody>{items.map(i => { const back = payback(i); return <tr key={i.id}><td><strong>{i.title}</strong></td><td>{i.owner}</td><td><span className={`ex-stage ${i.status === 'approved' ? 'live' : 'proposed'}`}>{i.status === 'approved' ? 'Approved' : 'Proposed'}</span>{i.status === 'proposed' && i.createdBy === mine && <small className="ex-note">Someone else approves</small>}</td><td className="num">{i.hardCostCents === null ? '—' : money(i.hardCostCents)}</td><td>{day(i.startDate)}</td><td>{day(i.targetDate)}</td><td>{back ? new Date(back).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—'}</td><td>{i.createdBy}{i.approvedBy ? `, approved by ${i.approvedBy}` : ''}</td>
          <td>{i.status === 'proposed' && i.createdBy !== mine && <button disabled={busy} onClick={() => approve(i)}>Approve</button>}</td></tr>; })}</tbody></table></div>}</section></>;
}

type Tile = [slug: string, name: string, facts: [string, string][], watch: boolean];
/** The month's model budget, read once for the tile and for what the office watches. */
type Budget = ReturnType<typeof useLoad<{ budget: { monthlyMicros: number } | null; use: Record<string, number>; leftMicros: number }>>;
/** One tile for each of the other modules, from what the sponsor may read there. */
function useModules(waiting: number, budget: Budget): Tile[] {
  const imports = useLoad<{ items: { status: string; rows: number; accepted: number }[] }>('/modules/data/imports'), models = useLoad<{ items: { status: string }[] }>('/modules/ai-infrastructure/models');
  const agents = useLoad<{ items: { versions: { status: string }[] }[] }>('/modules/governance/agents'), runs = useLoad<{ items: { status: string }[] }>('/runs'), releases = useLoad<{ items: { status: string }[] }>('/modules/engineering/releases'), approvals = useLoad<{ mine: unknown[]; waiting: unknown[] | null }>('/modules/governance/approvals');
  const n = (x: number | undefined) => x === undefined ? '—' : x.toLocaleString('en-US'), files = imports.data?.items, held = files?.filter(f => f.status === 'held').length ?? 0, rows = files?.reduce((s, f) => s + f.rows, 0), open = runs.data?.items.filter(r => ['queued', 'running', 'waiting'].includes(r.status)).length;
  const active = agents.data?.items.filter(a => a.versions[0]?.status === 'active').length, suspended = agents.data?.items.filter(a => a.versions[0]?.status === 'suspended').length ?? 0, proposed = releases.data?.items.filter(r => r.status === 'proposed').length ?? 0;
  return [['data', 'Data Platform', [[n(files?.length), 'files imported'], [n(rows), 'rows read']], held > 0], ['ai-infrastructure', 'AI Infrastructure', [[budget.data ? budget.data.budget ? `$${(budget.data.budget.monthlyMicros / 1e6).toLocaleString('en-US')}` : 'None' : '—', 'monthly model budget'], [n(models.data?.items.filter(m => m.status === 'approved').length), 'models approved']], !!budget.data && !budget.data.budget],
    ['agents', 'Agent Platform', [[n(active), 'agents active'], [n(open), 'runs open']], suspended > 0], ['engineering', 'Engineering and DevOps', [[n(releases.data?.items.length), 'releases on record'], [n(proposed), 'waiting for approval']], proposed > 0],
    ['governance', 'Administration and Governance', [[n(waiting), 'decisions waiting'], [n(suspended), 'agents suspended']], waiting > 0 || suspended > 0]];
}

type Seen = [label: string, figure: string, note: string];
const span = (minutes: number) => { const m = Math.round(minutes); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; }, usd = (micros: number) => `$${(micros / 1e6).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** A page holds the newest records only, so a count from one says how many it looked at. */
const among = (d: Page<unknown>, one: string) => `Of ${d.nextCursor ? 'the latest' : 'all'} ${d.items.length} ${d.items.length === 1 ? one : `${one}s`}`;
/** What the office watches, counted from records. The first three come from the work the company imported, under the company's own names for them; the others from what the platform recorded this month and in its latest runs. A figure this person may not read is left out, and never shown as an error. */
function useWatch(labels: Profile['watch'], many: string, budget: Budget): Seen[] {
  const base = useLoad<{ cases: { total: number; reassigned: number; reassignments: number; triageMinutes: number; medianMinutesToFirstAssignment: number | null } }>('/modules/data/reconciliation');
  const sorted = useLoad<Page<{ method: string; status: string; reasonCode: string | null; answer: { outcome: string } | null }>>('/modules/agents/runs'), calls = useLoad<Page<{ status: string; reason: string | null }>>('/modules/ai-infrastructure/calls');
  const c = base.data?.cases, b = budget.data, runs = sorted.data?.items.filter(r => r.method === 'agent'), count = (of: (r: NonNullable<typeof runs>[number]) => boolean) => runs?.filter(of).length ?? 0;
  const refused = calls.data?.items.filter(x => x.status === 'refused') ?? [], reasons = new Map<string, number>(); for (const x of refused) if (x.reason) reasons.set(x.reason, (reasons.get(x.reason) ?? 0) + 1);
  const top = [...reasons].sort((a, z) => z[1] - a[1])[0]?.[0], none = `No ${many} on record yet`, wait = '…';
  const seen: (Seen | false)[] = [
    !base.error && [labels[0], !c ? wait : c.medianMinutesToFirstAssignment === null ? 'None' : span(c.medianMinutesToFirstAssignment), !c ? '' : c.total ? `The middle one of ${c.total} ${many} on record` : none],
    !base.error && [labels[1], !c ? wait : c.total ? `${Math.round(c.reassigned / c.total * 100)}%` : 'None', !c ? '' : c.total ? `${c.reassigned} of ${c.total} were moved on, ${c.reassignments} ${c.reassignments === 1 ? 'move' : 'moves'} in all` : none],
    !base.error && [labels[2], !c ? wait : c.total ? `${(c.triageMinutes / c.total).toFixed(1)} min` : 'None', !c ? '' : c.total ? `${c.triageMinutes.toLocaleString('en-US')} minutes of people's time on ${c.total} ${many}` : none],
    !budget.error && ['Model spend this month', b ? usd(Object.values(b.use).reduce((s, n) => s + n, 0)) : wait, !b ? '' : b.budget ? `Of ${usd(b.budget.monthlyMicros)} a month. ${usd(b.leftMicros)} is left` : 'No budget is set, so every model request is refused'],
    !sorted.error && ['Sorted by an agent, approved by a person', sorted.data ? String(count(r => r.status === 'completed' && r.answer?.outcome === 'queue')) : wait, !sorted.data ? '' : runs!.length ? `${among({ items: runs!, nextCursor: sorted.data.nextCursor }, 'agent run')}. ${count(r => r.status === 'waiting')} wait for a person, ${count(r => r.reasonCode === 'approval_expired')} ran out of time` : 'No agent has run yet'],
    !calls.error && ['Refused before a model saw it', calls.data ? String(refused.length) : wait, !calls.data ? '' : calls.data.items.length ? `${among(calls.data, 'model request')}${top ? `. Most often: ${(REASONS[top] ?? top).toLowerCase()}` : ''}` : 'No model request yet'],
  ];
  return seen.filter(s => !!s);
}

function Dashboard({ p, items, approve, busy, mine, session }: { p: Profile; session: SessionT } & Live) {
  // The profile is a company's vocabulary. Signed in to another organization, the plain words are used.
  const own = p.company === session.tenantName, budget: Budget = useLoad('/modules/ai-infrastructure/budget'), watch = useWatch(own ? p.watch : ['From arrival to the first team', 'Cases sent to the wrong team', 'Time to sort a case'], own ? p.item.many : 'cases', budget);
  // Written by the agent for the weekly brief from the platform's own records. Someone who may not read it, or part of what it counts, gets no card.
  const briefs = useLoad<{ items: BriefT[] }>('/modules/agents/briefs'), brief = briefs.error ? undefined : newestBrief(briefs.data?.items);
  const pl = plan(items), approved = items.filter(i => i.status === 'approved'), pending = items.filter(i => i.status === 'proposed'), yours = pending.filter(i => i.createdBy !== mine), tiles = useModules(pending.length, budget);
  const committed = approved.reduce((s, i) => s + (i.hardCostCents ?? 0), 0), last = pl.months.length - 1, back = (i: InitiativeT) => { const t = payback(i); return t ? label(t, true) : '—'; }, today = new Date().toISOString().slice(0, 10);
  const yearly = (i: InitiativeT) => i.hardCostCents !== null && i.roiMonths ? i.hardCostCents / 100_000 * 12 / i.roiMonths : null;
  return <><div className="key-numbers ex-keys"><Metric label="Committed" value={<>{money(committed)}</>} detail={<>{approved.length} approved {approved.length === 1 ? 'initiative' : 'initiatives'}</>} target="Portfolio" /><Metric label="Spent by plan" value={<>{pl.months.length ? k(value(pl.cost, pl.now)) : '—'}</>} detail={<>Estimated spending accrued evenly from each approved initiative’s start to its target date.</>} target="Money in and money back" /><Metric label="Benefit by plan" value={<>{pl.months.length ? k(value(pl.benefit, pl.now)) : '—'}</>} detail={<>Projected benefit based on the approved initiatives’ estimated payback periods.</>} target="Money in and money back" /><Metric label="Projected payback" value={<>{pl.even === null ? 'Not in 2 years' : label(pl.months[Math.floor(pl.even)]!, true)}</>} detail={<>The projected month when cumulative benefit first exceeds the committed cost.</>} target="Money in and money back" /><Metric label="Projected net (2 years)" value={<>{pl.months.length ? `${pl.benefit[last]! >= pl.cost[last]! ? '+' : '−'}${k(Math.abs(pl.benefit[last]! - pl.cost[last]!))}` : '—'}</>} detail={<>Projected two-year benefit less spending. These are estimates, not measured savings.</>} valueClass={pl.months.length && pl.benefit[last]! >= pl.cost[last]! ? 'ex-up' : ''} target="Money in and money back" /></div>
    <div className="ex-two"><Card title="Money in and money back" aside={<span className="ex-key"><i className="cost" />Spent<i className="gain" />Benefit</span>}><Chart p={pl} /></Card>
      <Card title="Decisions for you">{yours.length ? <ul className="ex-decide">{yours.map(i => <li key={i.id}><div><b>Approve {i.title}</b><span>{i.hardCostCents === null ? 'No cost estimate' : money(i.hardCostCents)}{i.roiMonths ? `, estimated to pay back in ${i.roiMonths} months` : ''}. Proposed by {i.createdBy}</span></div><span className="ex-btns"><button className="primary" disabled={busy} onClick={() => approve(i)}>Approve</button></span></li>)}</ul> : <p className="empty">Nothing is waiting for you.</p>}
        {pending.length > yours.length && <p className="hint">{pending.length - yours.length} of your own {pending.length - yours.length === 1 ? 'proposals waits' : 'proposals wait'} for someone else.</p>}</Card></div>
    {!!watch.length && <Card title={`What ${own ? `${p.sponsor[0].split(' ').at(-1)}'s` : 'the sponsor\'s'} office watches`}><div className="key-numbers">{watch.map(([name, figure, note]) => <Metric key={name} label={name} value={figure} detail={note} target="Across the platform" />)}</div></Card>}
    {brief && <Card title="This week's brief"><BriefView b={brief} /></Card>}
    <Card title="Portfolio" aside={<span className="hint">Each owner's estimate; benefit is for a year</span>}>{items.length ? <div className="ex-table"><table><thead><tr><th>Initiative</th><th>Owner</th><th>Status</th><th className="num">Hard cost</th><th className="num">Benefit a year</th><th>Return</th><th>Pays back</th><th>Next call</th></tr></thead>
      <tbody>{items.map(i => { const b = yearly(i), c = (i.hardCostCents ?? 0) / 100_000; return <tr key={i.id}><td><strong>{i.title}</strong></td><td>{i.owner}</td><td><span className={`ex-stage ${i.status === 'approved' ? 'live' : 'proposed'}`}>{i.status === 'approved' ? 'Approved' : 'Proposed'}</span></td><td className="num">{i.hardCostCents === null ? '—' : money(i.hardCostCents)}</td><td className="num">{b === null ? '—' : k(b)}</td><td>{b !== null && c > 0 && <><div className="ex-bar"><i style={{ width: `${Math.min(b / c / 3, 1) * 100}%` }} /></div>{(b / c).toFixed(1)}×</>}</td><td>{back(i)}</td>
        <td>{i.status === 'proposed' ? 'Approve or decline' : !i.targetDate ? 'Give it a target date' : i.targetDate >= today ? `Due ${label(at(i.targetDate), true)}` : 'Check the results against its case'}</td></tr>; })}</tbody>
      <tfoot><tr><th scope="row" colSpan={3}>Approved</th><td className="num">{money(committed)}</td><td className="num">{k(approved.reduce((s, i) => s + (yearly(i) ?? 0), 0))}</td><td colSpan={3}></td></tr></tfoot></table></div> : <p className="empty">No initiative yet.</p>}</Card>
    <Card title="Across the platform"><div className="ex-mods">{tiles.map(([slug, name, facts, watch]) => <div key={slug} className={watch ? 'watch' : 'ok'}><h3><Link to={`/platform/modules/${slug}`}>{name}</Link></h3><dl>{facts.map(([v, l]) => <div key={l}><dd>{v}</dd><dt>{l}</dt></div>)}</dl></div>)}</div></Card></>;
}

export function ExecutiveDesignPage(props: ModulePageProps) {
  const p = useProfile(), [tab, setTab] = useState<'dashboard' | 'initiatives' | 'cases'>('dashboard'), [adding, setAdding] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState<RequestError>();
  const live = useLoad<{ items: InitiativeT[] }>('/initiatives'), items = live.data?.items ?? [];
  const act = async (work: () => Promise<unknown>) => { setBusy(true); setError(undefined); try { await work(); } catch (x) { setError(x as RequestError); } setBusy(false); live.reload(); };
  const approve = (i: InitiativeT) => void act(() => api('POST', `/initiatives/${i.id}/approve`));
  const add = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const f = new FormData(e.currentTarget), filled = (name: string) => String(f.get(name) ?? '').trim();
    // An estimate left empty is not sent, so it is recorded as not estimated and not as zero.
    const body = { title: filled('title'), problem: filled('problem'), ...(filled('cost') ? { hardCostCents: Math.round(Number(filled('cost')) * 100_000) } : {}), ...(filled('months') ? { roiMonths: Number(filled('months')) } : {}), ...(filled('start') ? { startDate: filled('start') } : {}), ...(filled('target') ? { targetDate: filled('target') } : {}) };
    void act(async () => { await api('POST', '/initiatives', body); setAdding(false); setTab('initiatives'); }); };
  const shared = { items, approve, busy, mine: props.session.name };
  return <div className="ex-design"><div className="page-head"><div><h1>Executive Management</h1></div>{props.can('initiative.create') && <button className="primary ex-new-initiative" aria-expanded={adding} onClick={() => setAdding(!adding)}>{adding ? 'Close' : 'New initiative'}</button>}</div>
    <Problem error={error ?? live.error} />
    {adding && <form className="panel ex-form" onSubmit={add}><label>Title<input name="title" required minLength={3} maxLength={120} autoFocus /></label><label>Business problem<input name="problem" required minLength={10} maxLength={1000} /></label><label>Hard cost, $K<input name="cost" type="number" min={0} step="1" /></label><label>Pays back in, months<input name="months" type="number" min={1} max={120} /></label><label>Start<input name="start" type="date" /></label><label>Target<input name="target" type="date" /></label><button className="primary" disabled={busy}>Propose</button></form>}
    <div className="module-tabs" role="group" aria-label="Part of Executive Management"><button aria-pressed={tab === 'dashboard'} onClick={() => setTab('dashboard')}>Overview</button><button aria-pressed={tab === 'initiatives'} onClick={() => setTab('initiatives')}>Initiatives</button><button aria-pressed={tab === 'cases'} onClick={() => setTab('cases')}>Investment cases</button></div>
    <div className="module-tab-panel">{tab === 'dashboard' ? <Dashboard p={p} session={props.session} {...shared} /> : tab === 'initiatives' ? <Initiatives {...shared} /> : <div className="ex-live"><ExecutivePage {...props} /></div>}</div></div>;
}
