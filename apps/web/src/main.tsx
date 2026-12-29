import { StrictMode, useCallback, useEffect, useRef, useState, type FormEvent, useLayoutEffect } from 'react';
import { TopPill } from './infra-pill.tsx';
import { createRoot } from 'react-dom/client';
import type { Action, CaseIntakeResult, DecisionT, EventT, InitiativeT, Page, RunT, SessionT } from '../../../packages/contracts/index.ts';
import type { z } from 'zod';
import { api, RequestError, SNAPSHOT } from './api.ts';
import { ICONS, StoryStrip } from './dashboard.tsx';
import { InfraSection } from './infra.tsx';
import { ThemeToggle } from './theme.tsx';
import { MODULE_PAGES } from './modules.ts';
import { MODULES, titleOf } from './pages.ts';
import { currentProfile, useProfile } from './profiles.ts';
import { ProfilePicker } from './profiles.tsx';
import { Calendar, Plan, Summary, Timeline, Views, VIEWS, type View } from './portfolio.tsx';
import { ACTION_NAMES, Link, navigate, onNavigate, Problem, REASONS, Status, TASK_NAMES, useLoad, when } from './ui.tsx';
import './style.css';

// A static host may answer /platform/modules/data from a folder of that name and add a slash to the address. The portal's addresses have none.
if (SNAPSHOT && location.pathname.length > 1 && location.pathname.endsWith('/')) history.replaceState(null, '', location.pathname.replace(/\/+$/, '') + location.search + location.hash);

const EVENTS: Record<string, string> = {
  'run.queued': 'Run accepted and queued', 'run.started': 'Work started', 'run.resumed': 'Work resumed after an interruption', 'effect.committed': 'Result saved', 'call.started': 'Outside call started', 'call.asked': 'Asked whether the outside call happened', 'call.succeeded': 'Outside call finished', 'call.refused': 'Outside call refused', 'call.not_made': 'Outside call not made', 'call.unknown': 'Outcome of the outside call is unknown',
  'run.continued': 'Work went on after the approval', 'approval.requested': 'Approval asked for', 'approval.approved': 'Change approved', 'approval.rejected': 'Change rejected',
  'run.completed': 'Run completed', 'run.failed': 'Run failed', 'run.cancelled': 'Run stopped', 'policy.denied': 'Run refused by policy',
};

type Person = { email: string; name: string; role: string; organization: string };
/** The person the portal opens as: the sponsor of the company whose profile is chosen. */
const personOf = (list: Person[], company: string, role = 'sponsor') => list.find(p => p.organization === company && p.role === role);
/** Whose screen each page is: the admin's for governance, the operator's where work is started, and the sponsor's elsewhere. */
const roleFor = (path: string) => path === '/platform/modules/governance' ? 'admin' : ['agents', 'data', 'engineering'].some(m => path === `/platform/modules/${m}`) ? 'operator' : 'sponsor';

/** People take longer than machines, so a waiting run is checked less often. */
const WAIT_MS = 3000;

function SignIn({ done }: { done: (s: SessionT) => void }) {
  const [error, setError] = useState<RequestError>(), [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setBusy(true); setError(undefined);
    try { done(await api<SessionT>('POST', '/session', Object.fromEntries(new FormData(e.currentTarget)))); } catch (x) { setError(x as RequestError); setBusy(false); }
  };
  return <main className="signin"><h1>Enterprise AI Platform</h1><p>Sign in with one of the synthetic accounts listed in the terminal that started the platform.</p>
    <form onSubmit={submit}><label>Email<input name="email" type="email" autoComplete="username" required /></label>
      <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
      <Problem error={error} /><button className="primary" disabled={busy}>Sign in</button></form></main>;
}

function Accept({ done }: { done: () => void }) {
  // The secret is after the # so it is never sent in a page request or written to a server log.
  const [token] = useState(() => location.hash.slice(1)), [error, setError] = useState<RequestError>(), [mismatch, setMismatch] = useState(false), [state, setState] = useState<'form' | 'busy' | 'done'>('form');
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); const form = new FormData(e.currentTarget); setError(undefined);
    const differ = form.get('password') !== form.get('again'); setMismatch(differ); if (differ) return;
    setState('busy');
    try { await api('POST', '/invitations/accept', { token, password: form.get('password') }); setState('done'); } catch (x) { setError(x as RequestError); setState('form'); }
  };
  if (state === 'done') return <main className="signin"><h1>You're in</h1><p>Your password is saved. Sign in with the email address you were invited with.</p><button className="primary" onClick={done}>Go to sign in</button></main>;
  if (!token) return <main className="signin"><h1>Accept your invitation</h1><p>This link is incomplete. Copy the whole link, or ask an admin for a new one.</p></main>;
  return <main className="signin"><h1>Accept your invitation</h1><p>Choose a password of at least 12 characters.</p>
    <form onSubmit={submit}><label>Password<input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={200} required /></label>
      <label>Password again<input name="again" type="password" autoComplete="new-password" required /></label>
      {mismatch && <p className="problem" role="alert">The two passwords are different.</p>}
      <Problem error={error} /><button className="primary" disabled={state === 'busy'}>Accept invitation</button></form></main>;
}

function RunTable({ runs }: { runs: RunT[] }) {
  if (!runs.length) return <p className="empty">No runs yet. An operator can start one from an approved initiative.</p>;
  return <div className="scroll stack"><table><thead><tr><th>Initiative</th><th>Status</th><th>Reason</th><th>Started by</th><th>Time</th></tr></thead><tbody>
    {runs.map(r => <tr key={r.id}><td><Link to={`/platform/runs/${r.id}`}>{r.initiativeTitle}</Link><span className="sub">{TASK_NAMES[r.task] ?? r.task}</span></td><td><Status value={r.status} /></td><td data-label="Reason">{r.reasonCode ? REASONS[r.reasonCode] ?? r.reasonCode : ''}</td><td data-label="Started by">{r.createdBy}</td><td data-label="Time">{when(r.createdAt)}</td></tr>)}
  </tbody></table></div>;
}

function Overview({ can }: { can: (a: Action) => boolean }) {
  const initiatives = useLoad<{ items: InitiativeT[] }>('/initiatives');
  const runs = useLoad<{ items: RunT[] }>('/runs', d => d.items.some(r => r.status === 'queued' || r.status === 'running') || (d.items.some(r => r.status === 'waiting') && WAIT_MS));
  const [error, setError] = useState<RequestError>(), [busy, setBusy] = useState(false), [proposing, setProposing] = useState(false);
  const [view, setView] = useState<View>(() => VIEWS.find(v => v[0] === location.hash.slice(1))?.[0] ?? 'list'), choose = (v: View) => { setView(v); history.replaceState(null, '', `#${v}`); };
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true); setError(undefined);
    try { await work(); } catch (x) { setError(x as RequestError); }
    setBusy(false); initiatives.reload(); runs.reload();
  };
  // The form stays open after a refusal, so that what was typed is not lost.
  const propose = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const form = e.currentTarget; const f = new FormData(form), filled = (name: string) => String(f.get(name) ?? '').trim();
    // An estimate that was left empty is not sent, so it is recorded as not estimated and not as zero.
    const body = { title: filled('title'), problem: filled('problem'), ...(filled('hardCost') ? { hardCostCents: Math.round(Number(filled('hardCost')) * 100) } : {}), ...(filled('roiMonths') ? { roiMonths: Number(filled('roiMonths')) } : {}), ...(filled('startDate') ? { startDate: filled('startDate') } : {}), ...(filled('targetDate') ? { targetDate: filled('targetDate') } : {}) };
    void act(async () => { await api('POST', '/initiatives', body); form.reset(); setProposing(false); }); };
  const items = initiatives.data?.items ?? [], all = runs.data?.items ?? [];
  return <><div className="page-head"><h1>Initiatives and runs</h1>{can('initiative.create') && !proposing && <button className="primary" onClick={() => setProposing(true)}>New initiative</button>}</div>
    
    <Problem error={error ?? initiatives.error ?? runs.error} />
    {proposing && <section className="panel"><h2>Propose an initiative</h2><form className="propose" onSubmit={propose}>
      <label>Title<input name="title" autoFocus required minLength={3} maxLength={120} /></label><label>Business problem<textarea name="problem" required minLength={10} maxLength={1000} rows={3} /></label>
      <div className="fields"><label>Hard cost, in dollars<input name="hardCost" type="number" min={0} max={10_000_000_000} step="1" inputMode="numeric" /></label><label>Months until it pays back, after delivery<input name="roiMonths" type="number" min={1} max={120} step="1" inputMode="numeric" /></label>
        <label>Start<input name="startDate" type="date" /></label><label>Target<input name="targetDate" type="date" /></label></div>
      
      <div className="actions"><button className="primary" disabled={busy}>Propose initiative</button><button type="button" disabled={busy} onClick={() => setProposing(false)}>Cancel</button></div></form></section>}
    {initiatives.data && !!items.length && <Summary items={items} />}
    <Views view={view} set={choose} counts={{ list: initiatives.data ? items.length : undefined, runs: runs.data ? all.length : undefined }} />
    {view === 'list' && <section><h2 className="sr">Initiatives</h2>{initiatives.data && !initiatives.data.items.length && <p className="empty">No initiatives yet. A sponsor can propose the first one.</p>}
      <ul className="initiatives">{initiatives.data?.items.map(i => <li key={i.id}><div><h3>{i.title}</h3><p>{i.problem}</p><p className="meta"><Status value={i.status} /> Proposed by {i.createdBy}{i.approvedBy && `, approved by ${i.approvedBy}`}</p><Plan i={i} /></div>
        <div className="actions">
          {i.status === 'proposed' && can('initiative.approve') && <button disabled={busy} onClick={() => act(() => api('POST', `/initiatives/${i.id}/approve`))}>Approve<span className="sr"> {i.title}</span></button>}
          {can('run.start') && <button className="primary" disabled={busy} onClick={() => act(async () => navigate(`/platform/runs/${(await api<RunT>('POST', '/runs', { initiativeId: i.id })).id}`))}>Start run<span className="sr"> for {i.title}</span></button>}
        </div></li>)}</ul></section>}
    {view === 'timeline' && <section><h2 className="sr">Timeline</h2>{initiatives.data && <Timeline items={items} />}</section>}
    {view === 'calendar' && <section><h2 className="sr">Calendar</h2>{initiatives.data && runs.data && <Calendar items={items} runs={all} />}</section>}
    {view === 'runs' && <section><h2 className="sr">Runs</h2>{runs.data && <RunTable runs={all} />}</section>}</>;
}

function ReceiptView({ receipt }: { receipt: RunT['receipts'][number] }) {
  if (receipt.kind !== 'case_intake_summary') return <section><h2>Result: {receipt.kind.replaceAll('_', ' ')}</h2><pre className="scroll">{JSON.stringify(receipt.result, null, 2)}</pre></section>;
  const result = receipt.result as z.infer<typeof CaseIntakeResult>;
  return <section><h2>Result</h2><p>{result.caseCount} synthetic service cases counted by category.</p>
    <table className="narrow"><thead><tr><th>Category</th><th className="num">Cases</th></tr></thead><tbody>{Object.entries(result.byCategory).map(([k, n]) => <tr key={k}><td>{k[0]!.toUpperCase() + k.slice(1)}</td><td className="num">{n}</td></tr>)}</tbody></table></section>;
}

function RunPage({ id }: { id: string }) {
  const run = useLoad<RunT>(`/runs/${id}`, r => r.status === 'queued' || r.status === 'running' || (r.status === 'waiting' && WAIT_MS));
  const events = useLoad<{ items: EventT[] }>(`/runs/${id}/events`);
  const status = run.data?.status, reload = events.reload;
  useEffect(() => { if (status) reload(); }, [status, reload]);
  if (run.error) return <><h1>Run</h1><Problem error={run.error} /></>;
  if (!run.data) return <p>Loading run…</p>;
  const r = run.data;
  return <><p className="back"><Link to="/platform">Initiatives and runs</Link></p><h1>{r.initiativeTitle}</h1>
    <p className="lede" aria-live="polite"><Status value={r.status} /> {r.reasonCode && (REASONS[r.reasonCode] ?? r.reasonCode)}</p>
    {r.status === 'waiting' && <p>Nothing is changed until someone else approves it. It ends by itself 30 minutes after it was asked. <Link to="/platform/modules/governance#approvals">See approvals</Link></p>}
    <dl><div><dt>Task</dt><dd>{TASK_NAMES[r.task]}<span className="sub mono">{r.task}</span></dd></div><div><dt>Run ID</dt><dd className="mono">{r.id}</dd></div><div><dt>Trace ID</dt><dd className="mono">{r.traceId}</dd></div><div><dt>Started by</dt><dd>{r.createdBy}</dd></div><div><dt>Policy version</dt><dd>{r.policyVersion ?? 'None active'}</dd></div></dl>
    {r.receipts.map(receipt => <ReceiptView key={receipt.id} receipt={receipt} />)}
    <section><h2>Timeline</h2><Problem error={events.error} /><ol className="timeline">{events.data?.items.map(e => <li key={e.eventId}><strong>{EVENTS[e.type] ?? e.type}</strong>
      <span>{typeof e.data.reasonCode === 'string' ? `${REASONS[e.data.reasonCode] ?? e.data.reasonCode}. ` : ''}{when(e.occurredAt)}</span></li>)}</ol></section></>;
}

function Decisions() {
  const [pages, setPages] = useState<string[]>([]), [refusals, setRefusals] = useState(false), before = pages.at(-1);
  const { data, error } = useLoad<Page<DecisionT>>(`/decisions?${new URLSearchParams({ ...(before ? { before } : {}), ...(refusals ? { refusals: 'true' } : {}) })}`);
  return <><h1>Access decisions</h1><Problem error={error} />
    <label className="decisions-filter"><input type="checkbox" checked={refusals} onChange={e => { setRefusals(e.target.checked); setPages([]); }} />Refusals only, including what waits for another person</label>
    {data && !data.items.length && <p className="empty">{refusals ? 'Nothing was refused.' : 'No decisions recorded yet.'}</p>}
    {!!data?.items.length && <div className="scroll stack"><table><thead><tr><th>Outcome</th><th>Action</th><th>Person</th><th>Reason</th><th>Policy</th><th>Time</th></tr></thead><tbody>
      {data.items.map(d => <tr key={d.id}><td><Status value={d.outcome === 'allow' ? 'allowed' : d.outcome === 'review' ? 'waiting' : 'denied'} /></td><td><strong>{ACTION_NAMES[d.action] ?? d.action}</strong></td><td data-label="Person">{d.actor}</td><td data-label="Reason">{REASONS[d.reasonCode] ?? d.reasonCode}</td><td data-label="Policy">{d.policyVersion ? `Version ${d.policyVersion}` : 'Not reached'}</td><td data-label="Time">{when(d.decidedAt)}</td></tr>)}</tbody></table></div>}
    {(before || data?.nextCursor) && <p className="actions"><button disabled={!before} onClick={() => setPages(p => p.slice(0, -1))}>Newer</button> <button disabled={!data?.nextCursor} onClick={() => setPages(p => [...p, data!.nextCursor!])}>Older</button></p>}</>;
}

function App() {
  const [path, setPath] = useState(location.pathname), [session, setSession] = useState<SessionT | null>(), [error, setError] = useState<RequestError>();
  const main = useRef<HTMLElement>(null);
  const [navCollapsed, setNavCollapsed] = useState(() => { try { return localStorage.getItem('platform.navCollapsed') === '1'; } catch { return false; } });
  const toggleNav = () => { const next = !navCollapsed; setNavCollapsed(next); try { localStorage.setItem('platform.navCollapsed', next ? '1' : '0'); } catch { /* Browsing without storage. */ } };
  // A page chosen from the menu opens at its top, and stays there while it is entered as its person and its content arrives.
  const toTop = useRef(false);
  onNavigate(to => { toTop.current = true; history.pushState(null, '', to); setPath(location.pathname); main.current?.focus({ preventScroll: true }); });
  // Started for local work, the server lets anyone act as one of its synthetic people. Then nobody signs in: the portal opens as the person chosen last, or the first sponsor.
  const [people, setPeople] = useState<Person[]>();
  const enter = useCallback(async (list: Person[], email?: string) => {
    const who = list.find(p => p.email === email) ?? personOf(list, currentProfile().company, roleFor(location.pathname)) ?? list.find(p => p.role === 'sponsor') ?? list[0];
    if (!who) return setSession(null);
    await api('POST', '/open/session', { email: who.email });
    setSession(await api<SessionT>('GET', '/session'));
  }, []);
  const refresh = useCallback(() => api<SessionT>('GET', '/session').then(setSession, (e: RequestError) => e.status === 401 ? setSession(null) : setError(e)), []);
  useEffect(() => {
    const pop = () => setPath(location.pathname); addEventListener('popstate', pop);
    void (async () => {
      const list = await api<{ items: Person[] }>('GET', '/open/people').then(r => r.items, () => undefined);
      if (!list?.length) return refresh();
      setPeople(list);
      await api<SessionT>('GET', '/session').then(setSession, (e: RequestError) => e.status === 401 ? enter(list) : Promise.reject(e));
    })().catch(setError);
    return () => removeEventListener('popstate', pop);
  }, []);
  // Choosing another profile enters its company.
  const company = useProfile().company;
  const as = people ? personOf(people, company, roleFor(path)) : undefined, entering = !!as && !!session && (session.tenantName !== company || session.role !== as.role);
  useEffect(() => { if (entering) void enter(people!, as!.email).catch(setError); }, [entering, as?.email]);
  // On a wide screen the top of the page; on a narrow one the content, which sits below the menu there.
  const top = () => { const m = main.current; scrollTo(0, m && innerWidth <= 760 ? Math.max(0, m.offsetTop - (document.querySelector('header')?.clientHeight ?? 0)) : 0); };
  useLayoutEffect(() => { if (!toTop.current) return; top(); if (!entering) { const t = setTimeout(() => { toTop.current = false; }, 1500); return () => clearTimeout(t); } }, [path, session?.userId, entering]);
  // The tab is named after the page, so that a bookmark, the history and a search result say which one it is.
  useEffect(() => { document.title = titleOf(path, SNAPSHOT); }, [path]);
  if (error) return <main className="signin"><h1>Enterprise AI Platform</h1><Problem error={error} /></main>;
  if (path === '/platform/accept') return <Accept done={() => { history.replaceState(null, '', '/platform'); setPath('/platform'); setSession(null); }} />;
  if (session === undefined) return null;
  if (!session) return <SignIn done={setSession} />;
  const can = (a: Action) => session.allowedActions.includes(a);
  const run = /^\/platform\/runs\/([\w-]+)$/.exec(path)?.[1], start = path === '/', module = MODULES.find(m => path === `/platform/modules/${m[0]}` || (start && m[0] === 'executive'));
  const ModulePage = module && MODULE_PAGES[module[0]];
  const home = path === '/platform';
  return <><a className="skip" href="#main">Skip to content</a>
    <header><div><strong className="tenant">{session.tenantName}</strong></div><div><ProfilePicker /><ThemeToggle />{people ? null : <><span>{session.name}, {session.role}</span>
      <button onClick={() => api('POST', '/session/revoke').then(() => { setSession(null); history.pushState(null, '', '/platform'); setPath('/platform'); }, setError)}>Sign out</button></>}</div></header>
    <div className={`layout${navCollapsed ? ' nav-collapsed' : ''}`}><nav aria-label="Platform" className="module-nav">
      <div className="nav-head"><h2>Modules</h2><button className="nav-toggle" aria-label={navCollapsed ? 'Expand module navigation' : 'Collapse module navigation'} title={navCollapsed ? 'Expand navigation' : 'Collapse navigation'} aria-expanded={!navCollapsed} aria-controls="module-links" onClick={toggleNav}><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={navCollapsed ? 'm9 18 6-6-6-6' : 'm15 18-6-6 6-6'} /></svg></button></div>
      <div className="module-links" id="module-links">{MODULES.map(([slug, name], i) => <Link key={slug} to={`/platform/modules/${slug}`} title={name} current={module?.[0] === slug}>{ICONS[slug]}<span className="nav-n" aria-hidden="true">{i + 1}</span><span className="nav-label">{name}</span></Link>)}</div></nav>
      <TopPill /><main id="main" key={session.userId} ref={main} tabIndex={-1}>{session.platformStopped && <p className="stopped" role="status"><strong>The platform is stopped.</strong> You can read records, but new work is refused until an admin or reviewer resumes it.</p>}
        {home ? <Overview can={can} /> : run ? <RunPage key={run} id={run} /> : path === '/platform/decisions' ? <Decisions />
        : entering ? null : module && ModulePage ? <><StoryStrip slug={module[0]} /><ModulePage can={can} session={session} refresh={refresh} /><InfraSection slug={module[0]} /></> 
        : <><h1>Page not found</h1><p><Link to="/platform">Go to initiatives and runs</Link></p></>}{SNAPSHOT && <footer className="demo-disclosure">Synthetic data · Read-only demo</footer>}</main></div></>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
