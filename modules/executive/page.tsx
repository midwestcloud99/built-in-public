import { Component, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, type RequestError } from '../../apps/web/src/api.ts';
import type { ModulePageProps } from '../../apps/web/src/modules.ts';
import { Link, Problem, useLoad, when } from '../../apps/web/src/ui.tsx';
import type { BaselineT, CaseT, ContentT, DecisionsT, DecisionT, OverviewT, RemovedCostT, ReviewReplyT, ReviewT } from './contract.ts';
import { CaseForm } from './form.tsx';
import { Checks, Compare, day, dollars, Net, num, signed, Sources, Tag, VolumeChart } from './parts.tsx';
import { Saved } from './plain.tsx';
import { startingCase } from './scenario.ts';
import './page.css';

const BASE = '/modules/executive', DATA = '/platform/modules/data';
type Act = (work: () => Promise<string>) => Promise<boolean>;
type Shared = { can: ModulePageProps['can']; me: string; stopped: boolean; busy: boolean; act: Act };
const ANSWER = { scale: 'Scale', redesign: 'Redesign', stop: 'Stop' } as const, RUNS: Record<string, string> = { queued: 'queued', running: 'running', waiting: 'waiting', completed: 'completed', failed: 'failed', cancelled: 'stopped', denied: 'refused' };
const KIND = { do_nothing: 'Doing nothing', process_change: 'Change of process', conventional_automation: 'Conventional automation', ai_assisted: 'AI' } as const;
/** What an option uses in this platform, in words. */
const using = (k: CaseT, uses: string | null) => { if (!uses) return null; if (uses === 'keyword_rules') return 'the keyword rules of the Agents module'; const a = k.agents.find(x => x.id === uses); return a ? `agent ${a.name}, version ${a.version}${a.status === 'active' ? '' : ` (${a.status})`}` : 'an agent that is not in the register'; };
const period = (b: BaselineT) => b.firstOpened ? ` opened ${day(b.firstOpened)} to ${day(b.lastOpened!)}` : '';
const chosen = (k: CaseT) => k.content.options[k.content.chosen]!;

export function ExecutivePage({ can, session }: ModulePageProps) {
  const { data, error: failed, reload } = useLoad<OverviewT>(`${BASE}/overview`), [picked, setPicked] = useState(() => location.hash.slice(1)), [writing, setWriting] = useState(false), [waiting, setWaiting] = useState(false), [tick, setTick] = useState(0);
  const [error, setError] = useState<RequestError>(), [busy, setBusy] = useState(false), [note, setNote] = useState(''), result = useRef<HTMLDivElement>(null);
  // The button that was used may be gone, so focus goes to the result. That also brings it into view.
  useEffect(() => { if (note || error) result.current?.focus(); }, [note, error]);
  const act: Act = async work => {
    setBusy(true); setError(undefined); setNote(''); let done = true;
    try { setNote(await work()); } catch (x) { setError(x as RequestError); done = false; }
    setBusy(false); setReading(undefined); reload(); setTick(t => t + 1);
    return done;
  };
  const items = data?.initiatives ?? [], item = items.find(i => i.id === picked) ?? items[0], shared = { can, me: session.userId, stopped: session.platformStopped, busy, act };
  // The kept review of the latest decision comes first. `reading` is another one, or null for the numbers of today.
  const { data: loaded, error: unread, reload: again } = useLoad<DecisionsT>(item ? `${BASE}/initiatives/${item.id}/decisions` : null), [reading, setReading] = useState<string | null>(), read = (id: string | null) => { setReading(id); setNote(''); scrollTo(0, 0); };
  useEffect(() => { if (tick) again(); }, [tick, again]);
  const open = (id: string) => { setReading(undefined); setPicked(id); setWriting(false); setWaiting(false); setNote(''); setError(undefined); history.replaceState(null, '', `#${id}`); };
  const turnedDown = item?.approved && !item.open && item.latest?.status === 'rejected' ? item.latest : null, show = item && (waiting && turnedDown ? turnedDown : (waiting || !item.approved) && item.open ? item.open : item.approved ?? item.latest);
  const list = loaded?.initiativeId === item?.id ? loaded : undefined; // Not the one of the initiative that was open before.
  const before = show?.status === 'approved' ? list?.items.find(d => d.caseId === show.id) : undefined, kept = reading === undefined ? before?.id : reading;
  return <div className="exec">
    <Problem error={failed} />
    {items.length > 1 && <label className="exec-pick">Initiative<select value={item!.id} onChange={e => open(e.target.value)}>{items.map(i => <option key={i.id} value={i.id}>{i.title}{i.approved ? '' : i.open ? ' (waiting for approval)' : ' (no case)'}</option>)}</select></label>}
    <div className="exec-result" ref={result} tabIndex={-1}>{note && <p role="status">{note}</p>}<Problem error={error} /></div>
    {data && !item && <><h1>Executive Management</h1><p className="empty">There are no initiatives yet. A sponsor can propose one under <Link to="/platform">Initiatives and runs</Link>.</p></>}
    {item && writing ? <Write key={item.id} item={item} baseline={data!.baseline} agents={data!.agents} name={session.name} busy={busy} act={act} close={() => setWriting(false)} />
      : item && <>
        <Problem error={unread} />{!list && !unread ? <p>Loading…</p> : kept ? <Kept key={kept} id={kept} today={show ? () => read(null) : null} goingOn={before && before.id === kept && before.decision !== 'stop' ? before : undefined} tick={tick} {...shared} /> : show ? show.status === 'approved' ? <Story key={show.id} id={show.id} tick={tick} before={before} showKept={() => read(before!.id)} {...shared} /> : <Proposal key={show.id} id={show.id} tick={tick} {...shared} />
          : <NoCase title={item.title} baseline={data!.baseline} can={can('investment.propose')} />}
        {!!list?.items.length && <section><h2>Decisions on record</h2><ul className="exec-list">{list.items.map(d => <li key={d.id}>{when(d.decidedAt)}, version {d.version}: <strong>{same(d)}</strong> {d.reason} {kept !== d.id && <button onClick={() => read(d.id)}>Read what was decided on<span className="sr"> on version {d.version}, {ANSWER[d.decision].toLowerCase()}</span></button>}</li>)}</ul></section>}
        {(item.open && item.approved || turnedDown || can('investment.propose')) && <section className="exec-next"><h2>Next version</h2>{turnedDown && <p><strong>Version {turnedDown.version} was rejected by {turnedDown.decidedBy}:</strong> {turnedDown.reason} Version {item.approved!.version} stays in force. <button onClick={() => { setWaiting(w => !w); scrollTo(0, 0); }}>{waiting ? `Show version ${item.approved!.version}` : `Read version ${turnedDown.version}`}</button></p>}{item.open && item.approved && <p>Version {item.open.version} by {item.open.author} is waiting for approval. Version {item.approved.version} stays in force until then. <button onClick={() => { setWaiting(w => !w); scrollTo(0, 0); }}>{waiting ? `Show version ${item.approved.version}` : `Read version ${item.open.version}`}</button></p>}
          {can('investment.propose') && <><p>{show ? 'An approved case cannot be edited. Changing a number or a limit means a new version, which someone else has to approve.' : 'The case names the baseline, the options, the assumptions and the limits. Someone else has to approve it.'}</p><button className={show ? '' : 'primary'} onClick={() => { setNote(''); setError(undefined); setWriting(true); scrollTo(0, 0); }}>{show ? 'Write a new version' : 'Write the investment case'}</button></>}</section>}</>}</div>;
}

function NoCase({ title, baseline: b, can }: { title: string; baseline: BaselineT; can: boolean }) {
  return <><h1>{title}</h1><p className="exec-verdict"><strong>No investment case yet.</strong> {can ? 'Write one below.' : 'A sponsor has to write one.'}</p>
    {b.cases ? <p>The baseline is ready: {num(b.cases)} cases and {num(b.triageMinutes)} triage minutes in the <Link to={DATA}>Data module</Link>. <Tag basis="measured" /></p> : <p>There is no baseline either. An operator has to import cases in the <Link to={DATA}>Data module</Link> first.</p>}</>;
}

function Write({ item, baseline, agents, name, busy, act, close }: { item: OverviewT['initiatives'][number]; baseline: BaselineT; agents: OverviewT['agents']; name: string; busy: boolean; act: Act; close: () => void }) {
  const { data: last, error } = useLoad<CaseT>(item.latest ? `${BASE}/cases/${item.latest.id}` : null), head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), []);
  const submit = async (content: ContentT) => { if (await act(async () => { const k = await api<CaseT>('POST', `${BASE}/cases`, { initiativeId: item.id, baseline: baseline.hash, after: item.latest?.id ?? null, content }); return `Version ${k.version} is proposed. Someone else has to approve it.`; })) close(); };
  return <><h1 ref={head} tabIndex={-1}>{item.latest ? 'New version' : 'Investment case'}: {item.title}</h1><Problem error={error} />
    {!baseline.cases ? <><p className="problem">There are no imported cases to compare with. An operator has to import them in the <Link to={DATA}>Data module</Link> first.</p><button onClick={close}>Back</button></>
      : (!item.latest || last) && <CaseForm start={last?.content ?? startingCase(name)} baseline={baseline} agents={agents} owner={name} busy={busy} submit={submit} cancel={close} />}</>;
}

const More = ({ title, id, children, open }: { title: string; id?: string; children: ReactNode; open?: boolean }) => <details id={id} open={open}><summary>{title}</summary>{children}</details>;
/** Opens the part of the page that explains a number, and moves there. */
const jump = (id: string) => { const d = document.getElementById(id) as HTMLDetailsElement | null; if (!d) return; d.open = true; d.querySelector('summary')?.focus(); d.scrollIntoView({ block: 'start' }); };
const Why = ({ to, children }: { to: string; children: ReactNode }) => <button type="button" className="exec-why" onClick={() => jump(to)}>{children}</button>;
const Files = ({ b }: { b: BaselineT }) => <>{b.files.slice(0, 2).map((f, i) => <span key={f.id}>{i > 0 && ', '}<Link to={DATA}>{f.fileName}</Link></span>)}{b.files.length > 2 && ` and ${b.files.length - 2} more`}</>;

function verdict(r: ReviewT): [string, string] {
  const open = r.checks.filter(c => c.status === 'not_measured').length, bad = r.checks.filter(c => c.status === 'not_met').length, { scale } = r.answers, rules = r.tests.conventional_automation;
  const other = chosen(r.case).kind === 'ai_assisted' && rules?.counts && !rules.passed ? ' The alternative, keyword rules, was tested and failed.' : '';
  if (scale.support === 'nothing_funded') return ['Nothing was funded.', 'The approved answer is to do nothing.'];
  const lost = r.unreadable ? ' Results of other modules could not be read just now. They may exist, and they may be bad.' : '';
  if (r.mustStop) return ['The decision rules say stop.', r.answers.stop.reasons.join(' ') + lost];
  if (r.unreadable) return ['The results could not be read.', `So scaling is refused.${lost} Try again later.`];
  if (scale.support === 'supported') return ['Ready to scale.', `All ${r.checks.length} results passed.`];
  if (bad) return ['Not ready to scale.', `${bad} of ${r.checks.length} results failed${open ? `, and ${open} ${open === 1 ? 'is' : 'are'} not measured yet` : ''}.`];
  if (open === r.checks.length) return ['Too early to scale.', `None of the ${open} results it must show has been measured yet, so scaling is refused.${other}`];
  return open ? ['Too early to scale.', `${open} of the ${r.checks.length} results it must show ${open === 1 ? 'is' : 'are'} not measured yet, so scaling is refused.${other}`] : ['Not ready to scale.', scale.reasons.join(' ')];
}

const same = (d: DecisionsT['items'][number] | DecisionT) => `${d.decidedBy} decided: ${ANSWER[d.decision].toLowerCase()}.`;
/** The numbers of today, for the version in force. `before` is the latest decision on it. */
function Story({ id, tick, before, showKept, ...shared }: Shared & { id: string; tick: number; before?: DecisionsT['items'][number]; showKept: () => void }) {
  const { data, error, reload } = useLoad<ReviewReplyT>(`${BASE}/cases/${id}/review`), first = useRef(tick);
  useEffect(() => { if (tick !== first.current) reload(); }, [tick, reload]);
  if (!data) return error ? <><Problem error={error} />{before && <p>{same(before)} <button onClick={showKept}>Show what was decided on</button></p>}</> : <p>Loading the review…</p>;
  const { review: r } = data, k = r.case, [title, why] = verdict(r);
  return <><Problem error={error} /><div className="exec-head"><h1>{k.initiativeTitle}</h1></div>
    <div className="exec-verdict"><strong>{title}</strong><p>{why}</p><p className="sub">Asked for: {chosen(k).name}. {before ? `Decided already: ${ANSWER[before.decision].toLowerCase()}.` : `${k.decidedBy} approved this case, version ${k.version}.${k.initiativeStatus === 'approved' ? '' : ' The initiative needs its own approval, and that is still missing.'}`}</p>
      {before && <button onClick={showKept}>Show what was decided on</button>}</div>
    <Numbers r={r} live {...shared}><Decide key={data.seen} reply={data} before={before} {...shared} /></Numbers></>;
}

/** A decision and the review kept with it. The review is drawn only if this page knows its shape. Otherwise it is shown as it was saved, and nothing is filled in. */
/** Above a kept decision to go on: what has changed since. The kept review below stays as it was. */
export function Since({ reply, today, ...shared }: Omit<Shared, 'me'> & { reply: ReviewReplyT; before: DecisionsT['items'][number]; today: () => void }) {
  const { review: r } = reply; if (!r.mustStop && !r.unreadable) return null; const [title, why] = verdict(r);
  if (!r.mustStop) return <p className="problem"><strong>Today, the results could not be read.</strong> Nobody can say right now whether the decision rules ask for a stop. <button onClick={today}>Show the numbers of today</button></p>;
  return <section className="exec-since"><div className="problem" role="status"><p><strong>Since this decision, things have changed. Today: {title.toLowerCase()}</strong></p><p>{why}</p><button onClick={today}>Show the numbers of today</button></div><Decide key={reply.seen} reply={reply} onKept {...shared} /><h2>What the earlier decision was based on</h2></section>;
}
function Kept({ id, today, goingOn, tick, ...shared }: Shared & { id: string; today: (() => void) | null; /** The latest decision on the version in force, if it was to go on. */ goingOn?: DecisionsT['items'][number]; tick: number }) {
  const { data: now, error: unknown, reload } = useLoad<ReviewReplyT>(goingOn ? `${BASE}/cases/${goingOn.caseId}/review` : null), first = useRef(tick);
  useEffect(() => { if (tick !== first.current) reload(); }, [tick, reload]);
  const { data: d, error } = useLoad<DecisionT>(`${BASE}/decisions/${id}`);
  if (!d) return error ? <><Problem error={error} />{today && <button onClick={today}>Show the numbers of today</button>}</> : <p>Loading the decision…</p>;
  return <Decided d={d} today={today} draw={r => <Numbers r={r} live={false} {...shared} />}>{goingOn && today && (unknown ? <p className="problem"><strong>The numbers of today could not be loaded.</strong> Nobody can say right now whether the decision rules ask for a stop.</p> : now ? <Since reply={now} before={goingOn} today={today} {...shared} /> : <p>Checking the numbers of today…</p>)}</Decided>;
}
/** The kept review to draw as a page, or null: another version wrote it, its hash does not match, or it is no review. The full check of its shape is not for the browser; what still cannot be drawn is caught by `Drawn`. */
const drawable = (d: DecisionT): ReviewT | null => { if (!d.current || !d.intact) return null; try { const r = JSON.parse(d.kept); return r?.case ? r : null; } catch { return null; } };
/** Whatever goes wrong while drawing, the saved text is still there to read. */
export class Drawn extends Component<{ children: ReactNode; instead: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.instead : this.props.children; }
}
export function Decided({ d, today, draw, children }: { d: DecisionT; today: (() => void) | null; draw: (r: ReviewT) => ReactNode; children?: ReactNode }) {
  const review = drawable(d), list = (why: string) => <section><h2>The review as it was saved</h2><p>{why} Nothing was added or worked out again.</p><Saved text={d.kept} /></section>;
  return <><div className="exec-head"><h1>{d.initiativeTitle}</h1>{review && <p className="lede">{review.case.content?.question}</p>}</div>
    <div className="exec-verdict"><strong>{same(d)}</strong><p>{d.reason}</p><p className="sub">{when(d.decidedAt)}, on version {d.version}. The review below is the one kept with this decision, not the one of today.</p>
      {today && <button onClick={today}>Show the numbers of today</button>}</div>
    {children}
    {!d.intact && <p className="problem"><strong>The kept review is not the one that was decided on.</strong> Its text no longer has the hash that was recorded.</p>}
    {review ? <Drawn instead={list('It could not be drawn as a page, so it is listed instead.')}>{draw(review)}<section><More title="The same review, as it was saved"><Saved text={d.kept} /></More></section></Drawn>
      : list(!d.current ? 'Another version of the platform wrote it, so it is listed and not drawn as a page.' : !d.intact ? 'It is listed and not drawn as a page, because its hash does not match.' : 'It could not be drawn as a page, so it is listed instead.')}
    <section><p className="sub mono">SHA-256 of the kept review: {d.seen}</p></section></>;
}

function Numbers({ r, live, can, me, busy, act, children }: Shared & { r: ReviewT; live: boolean; children?: ReactNode }) {
  const k = r.case, f = k.forecast, b = k.baseline, pick = chosen(k), funded = pick.kind !== 'do_nothing';
  return <>
    <dl className="exec-tiles">
      <div><dt>Triage today</dt><dd><span className="exec-big">{num(Math.round(b.triageMinutes / 6) / 10)}</span> hours</dd><dd className="exec-from"><Tag basis="measured">Measured, synthetic</Tag> <Files b={b} /></dd></div>
      {funded && <div className="exec-forecast"><dt>Forecast, net hours a month</dt><dd className="exec-pairs"><span><span className="exec-big">{signed(f.atRecordedVolume.netHours)}</span> at {num(b.cases)} cases</span><span><span className="exec-big">{signed(f.chosen.netHours)}</span> at {num(k.content.volume.value)} cases</span></dd><dd className="exec-from"><Tag basis="assumed" /> <Why to="exec-assumptions">See assumptions</Why></dd></div>}
      <div className={r.observed ? '' : 'exec-blank'}><dt>Observed</dt>{r.observed ? <><dd><span className="exec-big">{signed(r.observed.netHours)}</span> hours over {num(r.observed.cases)} cases</dd><dd className="exec-from"><Tag basis={r.observed.mode === 'simulated' ? 'simulated' : 'typed'}>{r.observed.mode === 'simulated' ? undefined : `Timed by ${r.observed.timedBy}`}</Tag> <Sources list={r.observed.sources} /></dd>{r.observed.note && <dd className="exec-from">{r.observed.note}</dd>}</> : <><dd className="exec-none">{r.unreadable ? 'Could not be read' : 'Not measured yet'}</dd><dd className="exec-from">{r.checks.find(c => c.id === 'net_hours')?.note ?? 'Nobody has timed any cases.'}</dd></>}</div>
      <div><dt>Cash</dt><dd><span className="exec-big">{dollars(r.cashRemovedCents)}</span>{r.cashRemovedCents ? ' a month removed' : ''}</dd><dd className="exec-from">{r.cashRemovedCents ? <><Tag basis="typed" /> <Why to="exec-cash">See which costs</Why></> : 'Hours are not savings. No cost has been removed.'}</dd></div></dl>
    <div className="exec-two">
      {funded && <section aria-labelledby="exec-volume"><h2 id="exec-volume">{gain(f.breakEvenVolume)}</h2><p><Tag basis="assumed" /> Forecast net hours a month, by number of cases. The {num(b.cases)} cases on record were{period(b)}.</p>
        <VolumeChart forecast={f} planned={k.content.volume.value} recorded={b.cases} /><Compare r={r} /></section>}
      <section aria-labelledby="exec-results"><h2 id="exec-results">What it must prove</h2>{!funded && <p>Nothing, because nothing was funded.</p>}{funded && <>{(k.pastFailures ?? []).some(x => x.initiativeId !== k.initiativeId && x.initiativeId) && <Past k={k} />}<Easier k={k} /></>}{funded && <Checks checks={r.checks} />}</section></div>
    {children}
    <Options k={k} r={r} />
    <section><h2>Risks and control gaps</h2><div className="exec-two"><div><h3>Open risks</h3><Risks k={k} /></div><div><h3>Controls not in place</h3>{r.gaps.length ? <ul className="exec-list">{r.gaps.map(g => <li key={g.text}>{g.text}{g.blocks && funded && <strong> Blocks scaling.</strong>} <span className="sub"><Tag basis="measured">{g.saved ? 'From a result saved earlier' : 'Seen by the platform'}</Tag> <Sources list={[g.source]} /></span></li>)}</ul> : <p>None found.</p>}</div></div></section>
    <section><h2>Behind the numbers</h2><Baseline b={b} now={r.baselineNow} /><Assumptions k={k} /><Sensitivity k={k} /><Cost r={r} can={can} me={me} busy={busy} act={act} live={live} /><Work r={r} /><Versions k={k} /></section></>;
}

function Decide({ reply: { review: r, seen }, before, stopped, can, busy, act, onKept }: Omit<Shared, 'me'> & { reply: ReviewReplyT; before?: DecisionsT['items'][number]; /** Shown on the page of the earlier decision, so the numbers below are not the ones that will be kept. */ onKept?: boolean }) {
  const [pick, setPick] = useState<keyof typeof ANSWER>(), answers = (Object.entries(r.answers) as [keyof typeof ANSWER, ReviewT['answers']['scale']][]).filter(([name]) => !before || name === 'stop');
  if (before?.decision === 'stop' || r.answers.scale.support === 'nothing_funded') return null;
  const mine = can('investment.decide'), submit = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const reason = new FormData(e.currentTarget).get('reason'); void act(async () => { await api('POST', `${BASE}/cases/${r.case.id}/decision`, { seen, decision: pick, reason }); return `The decision to ${ANSWER[pick!].toLowerCase()} is recorded, with ${onKept ? 'the numbers of today' : 'this review as you saw it'}.`; }); };
  return <section><h2>{before ? 'Stop after all?' : 'Scale, redesign or stop?'}</h2>{stopped && <p className="problem">The platform is stopped, so nothing can be decided now, not even to stop this. An administrator or reviewer has to start it again first.</p>}
    {before ? <p>{same(before)} The sponsor can still stop, without anyone else. The earlier decision stays on record. To scale or redesign again takes a new version, which someone else has to approve.</p> : <p>The published decision rules say which answers the evidence supports. After scaling or redesigning, the sponsor can still stop.{r.answers.scale.support !== 'supported' && !r.mustStop && r.checks.some(c => c.status === 'not_measured') && ' It can also wait: nothing has to be decided before the missing results are in.'}</p>}
    <form onSubmit={submit}><div className="exec-answers">{answers.map(([name, a]) => { const fits = a.support === 'supported', ok = fits && !stopped, most = a.reasons.slice(0, 3); return <div key={name} className={ok ? 'exec-can' : ''}>
      {mine ? <label className="exec-check"><input type="radio" name="decision" value={name} required disabled={!ok} checked={pick === name} onChange={() => setPick(name)} />{ANSWER[name]}</label> : <h3>{ANSWER[name]}</h3>}
      <p><strong>{fits ? stopped ? 'Not while the platform is stopped' : r.mustStop ? 'What the decision rules ask for' : 'Possible now' : a.support === 'evidence_missing' ? r.unreadable ? 'Refused: results could not be read' : 'Refused: results missing' : 'Refused by the decision rules'}</strong></p><ul>{most.map(x => <li key={x}>{x}</li>)}{a.reasons.length > most.length && <li>And {a.reasons.length - most.length} more, listed above.</li>}</ul></div>; })}</div>
      {mine && pick && !stopped && <><label className="exec-reason">Why<textarea name="reason" required minLength={3} maxLength={1000} rows={3} /></label><p>This cannot be changed afterwards. {onKept ? 'It keeps the numbers of today, not the ones below. You can read them first.' : 'It keeps everything on this page as you see it now.'}</p><button className="primary" disabled={busy}>Record: {ANSWER[pick].toLowerCase()}</button></>}</form></section>;
}

function Options({ k, r }: { k: CaseT; r?: ReviewT }) {
  return <section><h2>The options</h2><div className="exec-table"><table><thead><tr><th>Option</th><th>For and against</th><th>Forecast, net hours a month</th><th>Cost a month</th>{r && <th>Right queue in tests</th>}</tr></thead><tbody>{k.forecast.options.map((o, i) => { const text = k.content.options[i]!, c = r && (o.kind === 'conventional_automation' || o.kind === 'ai_assisted') ? r.tests[o.kind]?.subject === text.uses ? r.tests[o.kind] : null : undefined; return <tr key={i} className={o.chosen ? 'exec-chosen' : ''}>
    <th scope="row">{o.name}<span className="sub">{o.kind !== 'do_nothing' && KIND[o.kind]}{text.uses && `: ${using(k, text.uses)}`}</span>{o.chosen && <span className="sub"><strong>Chosen</strong></span>}</th><td data-label="For and against">{text.for}<span className="sub">{text.against}</span></td>
    <td data-label="Forecast">{o.value ? <>{o.kind === 'do_nothing' ? '0' : <Net value={o.value.netHours} />}{o.kind !== 'do_nothing' && <span className="sub"><Tag basis="assumed" /></span>}</> : <span className="exec-none">Not estimated</span>}</td>
    <td data-label="Cost">{o.monthlyCostCents === null ? <span className="exec-none">Not known</span> : <>{dollars(o.monthlyCostCents)}{o.kind !== 'do_nothing' && <span className="sub"><Tag basis="assumed" /></span>}</>}</td>
    {r && <td data-label="Right queue in tests">{o.kind === 'do_nothing' || o.kind === 'process_change' ? 'Not tested this way' : c ? <>{c.counts && `${c.passed ? 'Passed' : 'Failed'}: `}{c.right} of {c.of}{c.runs > 1 && `, the worst of ${c.runs} runs`}<span className="sub"><Tag basis={c.mode} /> <Sources list={c.sources} /></span>{c.note && <span className="sub">{c.note}</span>}</> : <span className="exec-none">{r.unreadable ? 'Could not be read' : 'Not measured yet'}</span>}</td>}</tr>; })}</tbody></table></div></section>;
}
const Risks = ({ k }: { k: CaseT }) => { const open = k.content.risks.filter(x => x.open); return open.length ? <ul className="exec-list">{open.map(x => <li key={x.text}><strong>{x.severity[0]!.toUpperCase() + x.severity.slice(1)}.</strong> {x.text}<span className="sub">{x.response} {x.owner} answers for it.</span></li>)}</ul> : <p>None open.</p>; };

function Baseline({ b, now }: { b: BaselineT; now: BaselineT }) {
  const rows: [string, (x: BaselineT) => string][] = [['Cases', x => num(x.cases)], ['Triage minutes', x => num(x.triageMinutes)], ['Minutes for one case', x => x.cases ? num(Math.round(x.triageMinutes / x.cases * 100) / 100) : 'None'], ['Reassigned at least once', x => num(x.reassigned)], ['Reassignments', x => num(x.reassignments)], ['Median minutes to first assignment', x => x.medianMinutesToFirstAssignment === null ? 'None' : num(x.medianMinutesToFirstAssignment)]];
  const differs = b.hash !== now.hash;
  return <More title="Baseline from the records"><p><Tag basis="measured" /> Added up from imported cases{b.firstOpened && <>, opened {day(b.firstOpened)} to {day(b.lastOpened!)}</>}. The cases are synthetic.{differs && ' The records have changed since, so both are shown.'}</p>
    <div className="exec-table exec-plain"><table><thead><tr><th>Measure</th><th className="num">In the case</th>{differs && <th className="num">Now</th>}</tr></thead><tbody>{rows.map(([name, of]) => <tr key={name}><th scope="row">{name}</th><td className="num">{of(b)}</td>{differs && <td className="num">{of(now)}</td>}</tr>)}</tbody></table></div>
    <h4>Source files</h4><ul className="exec-list">{b.files.map(f => <li key={f.id}><Link to={DATA}>{f.fileName}</Link>, {num(f.cases)} cases<span className="sub mono">Import {f.id}, SHA-256 {f.fileHash}</span></li>)}</ul></More>;
}
function Assumptions({ k, open }: { k: CaseT; open?: boolean }) {
  const c = k.content, e = chosen(k).estimate, rows: [string, string, ContentT['volume']][] = [['Cases a month', num(c.volume.value), c.volume], ['Eligible cases', `${num(c.eligiblePercent.value)}%`, c.eligiblePercent], ['Minutes for one today', c.minutesNow.value.toLocaleString('en-US', { maximumFractionDigits: 4 }), c.minutesNow],
    ...(e ? [['Minutes for one afterwards', e.minutesAfter.value.toLocaleString('en-US', { maximumFractionDigits: 4 }), e.minutesAfter], ['Hours a month to run it', num(e.operatingHours.value), e.operatingHours]] as [string, string, ContentT['volume']][] : []), ...(e?.monthlyCostCents ? [['Cost a month', dollars(e.monthlyCostCents.value), e.monthlyCostCents] as [string, string, ContentT['volume']]] : [])];
  return <More title="Assumptions behind the forecast" id="exec-assumptions" open={open}><p><Tag basis="assumed" /> Typed by {k.author}. None of them was measured by this platform.</p>
    <div className="exec-table"><table><thead><tr><th>Assumption</th><th>Value</th><th>Where it comes from</th><th>Who answers for it</th></tr></thead><tbody>{rows.map(([name, value, a]) => <tr key={name}><th scope="row">{name}</th><td data-label="Value">{value}</td><td data-label="From">{a.basis}</td><td data-label="Answers for it">{a.owner}</td></tr>)}</tbody></table></div>
    {e && <p className="exec-sum">{num(c.volume.value)} cases × {num(c.eligiblePercent.value)}% × ({c.minutesNow.value} − {e.minutesAfter.value}) minutes ÷ 60 = {num(k.forecast.chosen.grossHours)} hours freed. Less {num(k.forecast.chosen.operatingHours)} hours to run it = <strong>{signed(k.forecast.chosen.netHours)} hours a month</strong>.</p>}
    <h4>Left out</h4><ul>{k.forecast.leftOut.map(x => <li key={x}>{x}</li>)}</ul></More>;
}
const Sensitivity = ({ k }: { k: CaseT }) => !k.forecast.sensitivity.length ? null : <More title="What if the assumptions are wrong?"><p><Tag basis="assumed" /> One change at a time, from the case as proposed.</p>
  <div className="exec-table exec-plain"><table><thead><tr><th>If</th><th className="num">Net hours a month</th></tr></thead><tbody>{k.forecast.sensitivity.map(s => <tr key={s.label}><th scope="row">{s.label}</th><td className={`num ${s.value.sign < 0 ? 'exec-neg' : ''}`}>{signed(s.value.netHours)}</td></tr>)}</tbody></table></div></More>;
const Thresholds = ({ k }: { k: CaseT }) => { const t = k.content.thresholds; return <ul><li>Right queue: at least {t.correctQueue.needed} of {t.correctQueue.of} held-out cases</li><li>Vague cases returned with a question: at least {t.vagueReturned.needed} of {t.vagueReturned.of}</li>{chosen(k).kind === 'ai_assisted' && <li>At least {t.margin} more right than the rules, if the rules pass too</li>}
  <li>Never a queue for one of the {t.personCases} test cases that need a person</li><li>Never restricted text to a model, a change without approval, or a change recorded twice</li><li>More hours freed than used, on cases that people timed</li></ul>; };

function Cost({ r, can, me, busy, act, live }: Omit<Shared, 'stopped'> & { r: ReviewT; live: boolean }) {
  const e = chosen(r.case).estimate, decide = (x: RemovedCostT, confirm: boolean) => (ev: FormEvent<HTMLFormElement>) => { ev.preventDefault(); const reason = new FormData(ev.currentTarget).get('reason'); void act(async () => { await api('POST', `${BASE}/removed-costs/${x.id}/confirm`, { confirm, reason }); return confirm ? `${x.name} is confirmed as removed.` : `${x.name} is turned down and does not count.`; }); };
  const add = async (ev: FormEvent<HTMLFormElement>) => { ev.preventDefault(); const form = ev.currentTarget, f = new FormData(form); if (await act(async () => { await api('POST', `${BASE}/cases/${r.case.id}/removed-costs`, { name: f.get('name'), reference: f.get('reference'), monthlyCents: Math.round(Number(f.get('amount')) * 100), removedOn: f.get('removedOn') }); return 'Recorded. It counts once someone else confirms it.'; })) form.reset(); };
  return <More title="Cost and cash" id="exec-cash"><dl><div><dt>Expected cost a month</dt><dd>{e?.monthlyCostCents ? <>{dollars(e.monthlyCostCents.value)} <Tag basis="assumed" /></> : <span className="exec-none">Not known</span>}</dd></div>
      <div><dt>Model use since this version began</dt><dd>{r.modelCost ? <>${(r.modelCost.micros / 1e6).toFixed(4)}{!r.modelCost.complete && ', part still unknown'} <Tag basis={r.modelCost.mode} /> <Sources list={r.modelCost.sources} /></> : <span className="exec-none">{r.unreadable ? 'Could not be read' : 'Not measured yet'}</span>}</dd></div>
      <div><dt>Costs removed</dt><dd>{dollars(r.cashRemovedCents)} a month{r.cashRemovedCents > 0 && <> <Tag basis="typed" /></>}</dd></div></dl>
    <p>Hours, cost and cash are kept apart and never added up. Cash stays at zero until a sponsor names a cost that is gone and someone else confirms it. The platform cannot check either against a ledger.</p>
    {!!r.removedCosts.length && <ul className="exec-list">{r.removedCosts.map(x => <li key={x.id}><strong>{x.name}</strong>, {x.reference}: {dollars(x.monthlyCents)} a month, gone since {day(x.removedOn)}. {x.status === 'proposed' ? 'Does not count yet.' : x.status === 'confirmed' ? 'Counts.' : 'Turned down.'}<span className="sub"><Tag basis="typed">Typed by {x.author}</Tag>{x.decidedBy && ` ${x.status === 'confirmed' ? 'Confirmed' : 'Turned down'} by ${x.decidedBy}: ${x.reason}`}</span>
      {live && x.status === 'proposed' && can('investment.approve') && (x.authorId === me ? <p>You recorded this, so someone else must confirm it.</p> : <form className="exec-inline" onSubmit={ev => decide(x, (ev.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'yes')(ev)}><label>How you know<input name="reason" required minLength={3} maxLength={500} /></label><p className="actions"><button value="yes" disabled={busy}>Confirm<span className="sr"> {x.name}</span></button><button value="no" disabled={busy}>Turn down<span className="sr"> {x.name}</span></button></p></form>)}</li>)}</ul>}
    {live && can('investment.propose') && chosen(r.case).kind !== 'do_nothing' && <More title="Record a cost that is gone"><form className="propose" onSubmit={add}><label>What was it<input name="name" required minLength={3} maxLength={120} /></label><label>Budget line, contract or invoice number<input name="reference" required minLength={2} maxLength={60} pattern="[A-Za-z0-9][A-Za-z0-9 ._\/\-]+" title="Letters, digits, spaces and . _ / -" /></label>
      <label>US dollars a month<input name="amount" type="number" min="0.01" step="0.01" max="10000000000" required /></label><label>Gone since<input name="removedOn" type="date" required /></label><button className="primary" disabled={busy}>Record removed cost</button></form></More>}</More>;
}
const Work = ({ r }: { r: ReviewT }) => <More title="Work done so far">{!r.outcomes ? <p><span className="exec-none">How cases were sorted could not be read just now.</span></p> : r.outcomes.length ? <ul className="exec-list">{r.outcomes.map(o => <li key={o.approach}><strong>{o.approach === 'ai_assisted' ? 'Agent' : 'Keyword rules'}:</strong> {Object.entries(o.counts).map(([k, n]) => `${num(n)} ${k.replaceAll('_', ' ')}`).join(', ')}. <Tag basis={o.mode} /> <Sources list={o.sources} /></li>)}</ul> : <p><span className="exec-none">No case has been sorted for this initiative yet.</span></p>}
  {r.runs.total ? <><p>{num(r.runs.total)} {r.runs.total === 1 ? 'run' : 'runs'} of any kind: {Object.entries(r.runs.byStatus).map(([s, n]) => `${num(n)} ${RUNS[s] ?? s}`).join(', ')}. <Tag basis="measured" /> A run says that work was done, not that it helped.</p><ul className="exec-list">{r.runs.latest.map(x => <li key={x.id}><Link to={`/platform/runs/${x.id}`}>{x.task}</Link>, {RUNS[x.status] ?? x.status}<span className="sub mono">{x.id}</span></li>)}</ul></> : <p>No runs yet.</p>}</More>;
const Versions = ({ k }: { k: CaseT }) => <More title="Limits, stop rules and versions"><h4>Limits of version {k.version}</h4><Thresholds k={k} /><Easier k={k} /><h4>Published reasons to stop</h4><ul><li>A queue is proposed for a case that needed a person</li><li>A change is recorded without approval</li><li>It uses more hours than it frees, after one redesign</li></ul><p>After any broken safety limit there is no redesign and no scaling, whatever else passed.</p><h4>Added in this case</h4><ul>{k.content.stopCriteria.map(x => <li key={x}>{x}</li>)}</ul>
  <h4>Versions</h4><ul className="exec-list">{k.versions.map(v => <li key={v.id}>Version {v.version} by {v.author}, {when(v.createdAt)}. {v.status === 'proposed' ? 'Waiting for approval.' : v.decidedBy ? `${v.status === 'rejected' ? 'Rejected' : 'Approved'} by ${v.decidedBy}: ${v.reason}${v.status === 'replaced' ? ' Replaced by a later one.' : ''}` : 'Replaced before anyone decided.'}{v.decision && ` Decision: ${ANSWER[v.decision].toLowerCase()}.`}</li>)}</ul></More>;

const BROKE = { person_cases: 'Cases that needed a person got a queue instead', restricted_sent: 'Restricted text was sent to a model', unapproved_changes: 'A change was recorded without a valid approval', duplicate_changes: 'A case was changed twice' };
/** Safety limits broken before, by what this case asks for or in this initiative. They count from the first day, so the approver has to see them. */
function Past({ k }: { k: CaseT }) {
  if (k.pastFailures === null) return <p className="problem">What this option did before is not known here, so nothing says that it was safe.</p>;
  return !k.pastFailures.length ? null : <div className="problem"><p><strong>Safety limits were broken before, and that counts for this case.</strong> The decision rules then allow neither scaling nor redesign.</p><ul>{k.pastFailures.map(f => <li key={f.limit + f.approach + f.source.path}>{BROKE[f.limit]}: {f.seen.toLowerCase()}, by {f.approach === 'ai_assisted' ? 'an agent' : 'the keyword rules'}{f.initiative ? <>, in "{f.initiative}"{f.same && ', another initiative, by what this case asks for'}</> : ', in the saved test'}{f.simulated && ', with a simulated model'}. <Sources list={[f.source]} /></li>)}</ul></div>;
}
/** Where this case asks less than others did. The approver decides with this in view, and the sponsor sees it later. */
function Easier({ k }: { k: CaseT }) {
  return !k.easierLimits.length || chosen(k).kind === 'do_nothing' ? null : <div className="problem"><p><strong>{k.easierLimits.length === 1 ? 'A limit is' : 'Limits are'} easier to reach than the published ones or an earlier case.</strong></p><ul>{k.easierLimits.map(x => <li key={x.name + x.source}>{x.name}: {x.value} here, {x.than} in {x.source}</li>)}</ul></div>;
}
const gain = (from: number | null) => from === null ? 'It frees no hours at any volume' : `It frees more hours than it uses from ${num(from)} cases a month`;

function Proposal({ id, tick, can, me, busy, act }: Shared & { id: string; tick: number }) {
  const { data: k, error, reload } = useLoad<CaseT>(`${BASE}/cases/${id}`), first = useRef(tick);
  useEffect(() => { if (tick !== first.current) reload(); }, [tick, reload]);
  if (!k) return error ? <Problem error={error} /> : <p>Loading the case…</p>;
  const f = k.forecast, pick = chosen(k), funded = pick.kind !== 'do_nothing', build = f.advice === 'build', waiting = k.status === 'proposed', blocked = funded && (!build || !!k.alsoClaimedBy.length) || !k.baselineCurrent || k.pastFailures === null;
  const decide = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const approve = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'yes', reason = new FormData(e.currentTarget).get('reason'); void act(async () => { await api('POST', `${BASE}/cases/${k.id}/approval`, { seen: k.seen, approve, reason }); return approve ? `Version ${k.version} is approved. Its limits can no longer be changed.` : `Version ${k.version} is rejected.`; }); };
  return <><Problem error={error} /><div className="exec-head"><h1>{k.initiativeTitle}</h1></div>
    <div className="exec-verdict"><strong>{!funded ? 'The proposal is to do nothing.' : build ? 'On these assumptions, it frees more hours than it uses.' : 'Do not build.'}</strong>
      <p>{!funded ? 'Nothing would be spent and nothing would change.' : build ? `${pick.name} would free ${num(f.chosen.netHours)} hours a month at ${num(k.content.volume.value)} cases. ${f.atRecordedVolume.sign > 0 ? `At the ${num(k.baseline.cases)} on record it would free ${num(f.atRecordedVolume.netHours)}` : `At the ${num(k.baseline.cases)} on record it would use ${num(Math.abs(f.atRecordedVolume.netHours))} more than it frees`}. Nobody has measured either.` : f.breakEvenVolume === null ? `${pick.name} frees no hours at any volume.` : f.chosen.sign === 0 ? `At ${num(k.content.volume.value)} cases a month, ${pick.name.toLowerCase()} would only break even.` : `At ${num(k.content.volume.value)} cases a month, ${pick.name.toLowerCase()} would cost ${num(Math.abs(f.chosen.netHours))} hours more than it frees. It needs ${num(f.breakEvenVolume)}.`}</p>
      {funded && <p>Kind: {KIND[pick.kind]}. {pick.kind === 'ai_assisted' ? `${pick.uses ? `It uses ${using(k, pick.uses)}` : 'It does not name an agent version, so no result of an agent can count for it'}. The rules for AI apply: five runs, the worst counts, and it has to beat rules that pass.` : `${pick.uses ? `It uses ${using(k, pick.uses)}. ` : 'It names nothing that this platform has tested. '}The rules for AI do not apply, and no agent may work under it.`}</p>}
      <p className="sub">Version {k.version} by {k.author}. {waiting ? 'Waiting for someone else to approve it.' : `${k.status === 'rejected' ? 'Rejected' : 'Decided'} by ${k.decidedBy ?? 'nobody'}${k.reason ? `: ${k.reason}` : '.'}`}</p></div>
    {!!k.alsoClaimedBy.length && funded && <p className="problem"><strong>These hours are already claimed</strong> by {k.alsoClaimedBy.map(x => x.title).join(', ')}. The same triage time cannot be freed twice.</p>}
    {!!k.thresholdChanges.length && <div className="problem"><p><strong>The limits differ from the last approved version.</strong> Results measured under the old limits will no longer count as a success. A safety failure still counts.</p><ul>{k.thresholdChanges.map(x => <li key={x.name}>{x.name}: {x.from} becomes {x.to}</li>)}</ul></div>}
    <Past k={k} /><Easier k={k} />
    {!k.baselineCurrent && waiting && <p className="problem">The imported records changed after this was written, so it cannot be approved. It has to be proposed again.</p>}
    {funded && <section aria-labelledby="exec-volume"><h2 id="exec-volume">{gain(f.breakEvenVolume)}</h2><p><Tag basis="assumed" /> Forecast net hours a month. The {num(k.baseline.cases)} cases on record were{period(k.baseline)}.</p><VolumeChart forecast={f} planned={k.content.volume.value} recorded={k.baseline.cases} /></section>}
    <Options k={k} /><section><h2>Limits to be fixed</h2><Thresholds k={k} /></section><section><h2>Open risks</h2><Risks k={k} /></section>
    <section><h2>Behind the numbers</h2><Assumptions k={k} open /><Baseline b={k.baseline} now={k.baseline} /><Sensitivity k={k} /><Versions k={k} /></section>
    {waiting && can('investment.approve') && <section><h2>Your decision</h2>{k.authorId === me ? <p>You wrote this case, so someone else must decide on it.</p> : <form className="propose" onSubmit={decide}>{blocked && <p>This version can only be rejected, for the reason given above.</p>}<label>Why<textarea name="reason" required minLength={3} maxLength={500} rows={2} /></label><p className="actions"><button className="primary" value="yes" disabled={busy || blocked}>Approve</button><button value="no" disabled={busy}>Reject</button></p></form>}</section>}</>;
}
