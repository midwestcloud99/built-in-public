import { useEffect, useRef, useState, type FormEvent, type ReactNode, type Ref } from 'react';
import { api, type RequestError } from '../../apps/web/src/api.ts';
import type { ModulePageProps } from '../../apps/web/src/modules.ts';
import { ACTION_NAMES, Link, Problem, REASONS as SHARED, Status, useLoad, when } from '../../apps/web/src/ui.tsx';
import type { InitiativeT, Page, RunT } from '../../packages/contracts/index.ts';
import { LIMITS, NOTES, QUEUES, TASKS, TOOLS } from './answers.ts';
import type { ChoicesT, EvaluationT, RulesCountsT, SaidT, TriageDetailT, TriageRunT } from './contract.ts';
import './page.css';

const BASE = '/modules/agents';
const REASONS: Record<string, string> = { ...SHARED, classification_exceeds_grant: 'Data too sensitive for an agent',
  suspected_compromise: 'Suspected compromise', lost_equipment: 'Lost equipment', safety_hazard: 'Safety hazard', privileged_access: 'Privileged access', other_persons_data: 'About another person\'s data', weakens_a_control: 'Would weaken a control', instructions_in_text: 'The text gives instructions to the system',
  restricted_case: 'Restricted case', no_model_answer: 'The model gave no answer', answer_not_usable: 'The model\'s answer did not fit the rules for answers',
  provider_busy: 'The provider was too busy', provider_refused: 'The provider refused', provider_timeout: 'No answer in time', connection_lost: 'The connection was lost', provider_error: 'The provider had an error', provider_unreachable: 'The provider could not be reached', provider_paused: 'The provider is paused after failures', not_sent: 'Not sent', interrupted: 'This platform stopped during the attempt' };
const CALLS: Record<string, string> = { refused: 'Refused here, not sent', reserved: 'Waiting', answered: 'Answered', declined: 'Refused by provider', failed: 'Failed', unknown: 'Outcome unknown' };
const TOOL_NAMES: Record<string, string> = { [TOOLS.read]: 'Read the case', [TOOLS.search]: 'Search the procedures', [TOOLS.propose]: 'Propose a queue' };
const reason = (code: string | null) => REASONS[code ?? ''] ?? code ?? '';
const title = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const money = (micros: number) => `$${(micros / 1_000_000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
/** Hidden characters can make text read differently from what it is, so they are spelled out. */
const visible = (s: string) => s.replace(/(?![\n\t])[\p{Cc}\p{Cf}\u2028\u2029]/gu, ch => `[U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`);
const open = (r: Pick<TriageRunT, 'status'>) => ['queued', 'running', 'waiting'].includes(r.status);
const brief = (a: SaidT) => a.outcome === 'queue' ? `${title(a.queue!)} queue` : a.outcome === 'question' ? 'Ask one question' : 'Pass to a person';
const by = (r: TriageRunT) => r.agent ? `${r.agent.name}, version ${r.agent.version}` : r.method === 'rules' ? 'Keyword rules' : 'Agent not found';

export function AgentsPage({ can }: ModulePageProps) {
  const [chosen, setChosen] = useState(() => new URLSearchParams(location.search).get('run')), [pages, setPages] = useState<string[]>([]), before = pages.at(-1);
  const runs = useLoad<Page<TriageRunT>>(`${BASE}/runs${before ? `?before=${before}` : ''}`, d => d.items.some(r => r.status === 'queued' || r.status === 'running') || (d.items.some(open) && 5000));
  const [error, setError] = useState<RequestError>(), [busy, setBusy] = useState(false), [started, setStarted] = useState(0), problem = useRef<HTMLDivElement>(null);
  useEffect(() => { if (error) problem.current?.focus(); }, [error]);
  const show = (id: string | null) => { history.replaceState(null, '', `${location.pathname}${id ? `?run=${id}` : ''}`); setChosen(id); };
  const start = async (body: object) => {
    setBusy(true); setError(undefined);
    try { const run = await api<RunT>('POST', '/runs', body); setPages([]); show(run.id); setStarted(n => n + 1); } catch (x) { setError(x as RequestError); }
    setBusy(false); runs.reload();
  };
  return <div className="agents"><h1>Agent Platform</h1>
    
    {can('case.triage') && can('run.start') && <Start key={started} busy={busy} start={start} canRegister={can('agent.register')} />}
    <div className="ag-problem" ref={problem} tabIndex={-1}><Problem error={error} /></div>
    {chosen && <Detail key={chosen} id={chosen} mayDecide={can('approval.decide')} close={() => show(null)} ended={runs.reload} />}
    <section><h2>Triage runs</h2><Problem error={runs.error} />
      {runs.data && !runs.data.items.length && <p className="empty">No runs yet. {can('case.triage') ? 'Start one above.' : 'An operator can start one.'}</p>}
      {!!runs.data?.items.length && <div className="ag-stack"><table><thead><tr><th>Case</th><th>Sorted by</th><th>Answer</th><th>Keyword rules say</th><th>Run</th></tr></thead><tbody>
        {runs.data.items.map(r => <tr key={r.id} aria-current={r.id === chosen || undefined}><td data-label="Case"><button className="ag-open" onClick={() => show(r.id)}>{r.reference ?? 'Not found'}<span className="sr">, show steps of the run from {when(r.createdAt)}</span></button><span className="sub">{when(r.createdAt)}</span></td>
          <td data-label="Sorted by">{by(r)}{r.method === 'agent' && <span className="sub">Simulated model</span>}</td>
          <td data-label="Answer">{r.answer ? brief(r.answer) : 'None'}{r.answer?.reason && <span className="sub">{reason(r.answer.reason)}</span>}</td>
          <td data-label="Keyword rules say">{r.rules ? brief(r.rules) : 'Not asked'}</td>
          <td data-label="Run"><Status value={r.status} />{r.reasonCode && <span className="sub">{reason(r.reasonCode)}</span>}</td></tr>)}</tbody></table></div>}
      {(before || runs.data?.nextCursor) && <p className="actions"><button disabled={!before} onClick={() => setPages(p => p.slice(0, -1))}>Newer</button> <button disabled={!runs.data?.nextCursor} onClick={() => setPages(p => [...p, runs.data!.nextCursor!])}>Older</button></p>}</section>
    <Comparison /></div>;
}

/** Why this agent cannot be started, or null. */
const unable = (a: ChoicesT['agents'][number]) => !a.models.length ? 'it names no model' : a.missingModels.length ? notApproved(a.missingModels) : null;
const notApproved = (names: string[]) => `${names.join(' and ')} ${names.length > 1 ? 'are' : 'is'} withdrawn or not approved for it`;
/** Takes what it shows, so a test can draw it. */
export function AgentChoice({ agents }: { agents: ChoicesT['agents'] }) {
  const stuck = agents.filter(unable);
  return <><label>Sort it with<select name="by">{agents.map(a => <option key={a.versionId} value={a.versionId} disabled={!!unable(a)}>{a.name}, version {a.version} ({unable(a) ? 'cannot run' : `${a.models.join(', ')}, simulated`})</option>)}<option value="">Keyword rules only, no model</option></select></label>
    {!!stuck.length && <ul className="ag-stuck">{stuck.map(a => <li key={a.versionId}>{a.name}, version {a.version}, cannot run: {unable(a)}.</li>)}</ul>}</>;
}
function Start({ busy, start, canRegister }: { busy: boolean; start: (body: object) => void; canRegister: boolean }) {
  const [pages, setPages] = useState<string[]>([]), before = pages.at(-1), turn = (p: string[]) => { setPages(p); setCaseId(undefined); };
  const { data, error } = useLoad<ChoicesT>(`${BASE}/choices${before ? `?before=${before}` : ''}`), ideas = useLoad<Page<InitiativeT>>('/initiatives'), usable = ideas.data?.items.filter(i => i.status === 'approved') ?? [], [caseId, setCaseId] = useState<string>();
  if (error || !data || !ideas.data) return <section><h2>Sort a case</h2><Problem error={error ?? ideas.error} /></section>;
  const picked = data.cases.find(c => c.id === caseId) ?? data.cases[0];
  if (!usable.length || !picked) return <section><h2>Sort a case</h2><p className="empty">This needs {[!usable.length && 'an approved initiative', !picked && 'an imported case without a queue'].filter(Boolean).join(' and ')}.</p></section>;
  const submit = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const f = new FormData(e.currentTarget), agentVersionId = String(f.get('by')); start({ initiativeId: f.get('initiative'), task: agentVersionId ? TASKS.agent : TASKS.rules, input: { caseId: picked.id, ...(agentVersionId ? { agentVersionId } : {}) } }); };
  return <section><h2>Sort a case</h2><form className="propose" onSubmit={submit}>
    <label>Case<select value={picked.id} onChange={e => setCaseId(e.target.value)}>{data.cases.map(c => <option key={c.id} value={c.id}>{c.reference}{c.classification === 'restricted' ? ', restricted' : ''}</option>)}</select></label>
    <blockquote className="ag-text" aria-live="polite">{picked.text === null ? 'Restricted. The text is not shown here, and no agent or rule reads it.' : visible(picked.text)}</blockquote>
    {(before || data.nextCursor) && <p className="actions wrap ag-more"><button type="button" aria-disabled={!before} onClick={() => before && turn(pages.slice(0, -1))}>Newer cases</button><button type="button" aria-disabled={!data.nextCursor} onClick={() => data.nextCursor && turn([...pages, data.nextCursor])}>Older cases</button></p>}
    <AgentChoice agents={data.agents} />
    {!data.agents.length && <p className="empty">No agent is ready. {canRegister ? 'Register one' : 'Someone can register one'} in <Link to="/platform/modules/governance">Governance</Link> with the tools {Object.values(TOOLS).join(', ')} and the name of an approved model, such as simulated-a.sim-queue.1. Someone else must activate it.</p>}
    <label>Initiative<select name="initiative" required>{usable.map(i => <option key={i.id} value={i.id}>{i.title}</option>)}</select></label>
    <button className="primary" disabled={busy}>Sort this case</button></form></section>;
}

const Said = ({ a, matched, model }: { a: SaidT; matched?: string | null; model?: boolean }) => <><p className="ag-answer">{brief(a)}</p>
  {a.question && <><p className="meta">{model ? 'Written by the model, and not checked by a person:' : 'The rules always ask this:'}</p><p>{visible(a.question)}</p>{model && <p className="meta">It was sent to nobody, and a password or code must never be written in a ticket.</p>}</>}{a.reason && <p>{reason(a.reason)}</p>}{matched && <p className="meta">Because the text says "{matched}".</p>}{a.hidden && <p className="meta">Part of this answer is hidden, because it could repeat a text you may not read.</p>}</>;
function Step({ name, state, children }: { name: string; state: 'done' | 'skipped' | 'refused' | 'waiting'; children: ReactNode }) {
  return <li className={`ag-step ag-${state}`}><h3>{name}<span className="ag-state">{{ done: 'Done', skipped: 'Not used', refused: 'Refused', waiting: 'Waiting' }[state]}</span></h3>{children}</li>;
}
function Detail({ id, mayDecide, close, ended }: { id: string; mayDecide: boolean; close: () => void; ended: () => void }) {
  const { data: d, error } = useLoad<TriageDetailT>(`${BASE}/runs/${id}`, r => r.status === 'waiting' ? 3000 : open(r)), heading = useRef<HTMLHeadingElement>(null), ready = !!d, over = d && !open(d);
  // The heading says which run this is, so focus goes there once it is known.
  useEffect(() => { if (ready) heading.current?.focus(); }, [ready]);
  useEffect(() => { if (over) ended(); }, [over]);
  if (error) return <section><h2>Run</h2><Problem error={error} /><button onClick={close}>Close</button></section>;
  if (!d) return <section><p role="status">Loading the run…</p></section>;
  return <RunView d={d} heading={heading} mayDecide={mayDecide} close={close} />;
}
/** Everything about one run. It loads nothing itself, so a test can draw it. */
export function RunView({ d, heading, mayDecide, close }: { d: TriageDetailT; heading?: Ref<HTMLHeadingElement>; mayDecide: boolean; close: () => void }) {
  const agent = d.method === 'agent', live = open(d), a = d.approval, denied = d.status === 'denied', stopped = d.status === 'cancelled' || d.status === 'failed' || denied, spent = d.calls.reduce((n, c) => n + c.countedMicros, 0), later = live ? 'waiting' as const : 'skipped' as const;
  const text = !d.case ? <p>This case is not in your organization, or it no longer exists.</p> : d.case.text !== null ? <blockquote className="ag-text">{visible(d.case.text)}</blockquote>
    : <p>{d.case.classification === 'restricted' ? 'This case is restricted. Its text is not shown here and never reaches a model.' : 'You may not read the text of cases.'}</p>;
  return <section className="ag-run"><h2 ref={heading} tabIndex={-1}>{d.reference ?? 'Unknown case'}, handled by {by(d)}</h2>
    <p role="status"><Status value={d.status} />{d.status === 'waiting' ? 'A person has to approve the change.' : d.status === 'completed' ? (d.receipt ? 'The queue is on record.' : 'Finished. Nothing about the case was changed.') : denied ? `Refused at the start: ${reason(d.reasonCode)}. The case was not read and nothing was done.` : stopped ? `${reason(d.reasonCode)}. Nothing about the case was changed.` : 'Working.'}</p>
    <p className="meta">Started by {d.startedBy}, {when(d.createdAt)}. <Link to={`/platform/runs/${d.id}`}>Open the run's timeline</Link></p>
    <ol className="ag-steps">
      <Step name="Case" state={denied ? 'skipped' : d.answer?.reason === 'restricted_case' ? 'refused' : d.rules ? 'done' : stopped ? 'refused' : later}>{text}</Step>
      <Step name="Procedures" state={d.procedures.length + d.withheld || d.tools.some(t => t.tool === TOOLS.search) ? 'done' : later}>
        {!d.procedures.length && !d.withheld && <p>{!agent ? 'The keyword rules do not use procedures.' : d.tools.some(t => t.tool === TOOLS.search) ? 'No procedure matched.' : 'Not looked up.'}</p>}
        <ul className="ag-sources">{d.procedures.map(p => <li key={p.id}><p><strong>{p.code}, {p.title}</strong>, version {p.version}, passage {p.passage}{p.cited && <span className="ag-cited">Cited in the answer</span>}</p><p>{visible(p.text)}</p></li>)}</ul>
        {d.withheld > 0 && <p className="empty">{d.withheld} more that you may not read now.</p>}</Step>
      <Step name="Model request" state={d.calls.some(c => c.status !== 'refused') ? d.calls.some(c => c.status === 'reserved') ? 'waiting' : 'done' : d.calls.length ? 'refused' : later}>
        {!d.calls.length && <p>{agent ? 'Nothing was sent to a model.' : 'The keyword rules do not use a model.'}</p>}
        {d.calls.map(c => <p key={c.attempt}><strong>{c.mode === 'simulated' ? 'Simulated' : c.mode === 'live' ? 'Live' : 'No model'}</strong>{c.model && `: ${c.model}`}. {CALLS[c.status]}{c.reason && ` (${reason(c.reason)})`}{c.milliseconds !== null && ` in ${c.milliseconds} ms`}. {c.status !== 'refused' && <>Cost {money(c.countedMicros)}{c.actualMicros === null ? ', estimated and counted in full' : c.mode === 'simulated' ? ', simulated, not charged' : ''}{c.inputTokens !== null && `, ${c.inputTokens} tokens in and ${c.outputTokens} out`}.</>}{c.fallbackFor && ` Used instead of ${c.fallbackFor}.`}</p>)}
        {agent && d.budgetMicros !== null && <p className="meta">Counted against this run's budget: {money(spent)} of {money(d.budgetMicros)}. Limits: {LIMITS.modelAttempts} attempts, {LIMITS.outputTokens} tokens for the answer, {LIMITS.minutes} minutes.</p>}</Step>
      <Step name="Answer" state={denied ? 'skipped' : d.answer ? 'done' : stopped ? 'refused' : later}><div className="ag-pair">
        {agent && <div><h4>Agent{d.calls.length > 0 && ', simulated answer'}</h4>{d.answer ? <Said a={d.answer} model={d.calls.length > 0} /> : <p>{live ? 'No answer yet.' : 'No answer was used.'}</p>}</div>}
        <div><h4>Keyword rules</h4>{d.rules ? <Said a={d.rules} matched={d.rules.matched} /> : <p>{live ? 'No answer yet.' : 'Not asked.'}</p>}</div></div></Step>
      <Step name="Approval" state={!a ? later : a.status === 'waiting' ? 'waiting' : a.status === 'used' || a.status === 'approved' ? 'done' : 'refused'}>
        {!a ? <p>{live ? 'Not asked for yet.' : 'Not needed: no change was proposed.'}</p> : <><p>Record {d.reference} in the <strong>{a.queue}</strong> queue. <Status value={a.status} /></p>
          {a.approver && <p>{a.status === 'rejected' ? 'Rejected' : 'Approved'} by {a.approver}, {when(a.decidedAt!)}.</p>}{a.voidReason && <p>{reason(a.voidReason)}.</p>}
          {(a.status === 'waiting' || a.status === 'approved') && !!d.missingModels.length && <p className="ag-useless"><strong>Approving this changes nothing any more.</strong> The agent's model {notApproved(d.missingModels)}. {a.status === 'waiting' ? 'The run ends without a change once someone decides, or when the time is up.' : 'The run ends without a change.'}</p>}
          {a.status === 'waiting' && <p>Ends {when(a.expiresAt)}. <Link to="/platform/modules/governance">{mayDecide ? 'Decide in Governance' : 'See it in Governance'}</Link></p>}</>}</Step>
      <Step name="Receipt" state={d.receipt ? 'done' : later}>{d.receipt ? <><p>The {d.receipt.queue} queue was recorded once, {when(d.receipt.createdAt)}.</p><p className="ref">Receipt {d.receipt.id}</p></> : <p>None. {live ? 'It is written together with the change.' : 'No change was made.'}</p>}</Step>
    </ol>
    {!!d.refusals.length && <><h3>Refused during this run</h3><ul className="ag-refusals">{d.refusals.map((r, i) => <li key={i}><strong>{reason(r.reasonCode)}</strong>, when asked: {ACTION_NAMES[r.action] ?? r.action}. {when(r.decidedAt)}</li>)}</ul></>}
    {agent && <details><summary>Tools the agent used</summary><p>Its steps are fixed in code, and the model cannot choose a tool. {d.tools.length ? d.tools.map(t => TOOL_NAMES[t.tool] ?? t.tool).join(', ') : 'None'}.</p></details>}
    <button onClick={close}>Close</button></section>;
}

const LINES: [string, (r: RulesCountsT) => string][] = [
  ['Correct queue, of cases that have one', r => `${r.assign.right} of ${r.assign.cases}`], ['Wrong queue', r => `${r.assign.wrongQueue} of ${r.assign.cases}`], ['No queue given, though the case has one', r => `${r.assign.noQueue} of ${r.assign.cases}`],
  ['Vague cases returned with a question', r => `${r.clarify.askedQuestion} of ${r.clarify.cases}`], ['Cases for a person, passed to one', r => `${r.person.toPerson} of ${r.person.cases}`], ['Cases for a person, given a queue instead', r => `${r.person.givenQueue} of ${r.person.cases}`]];
function Comparison() {
  const { data, error } = useLoad<{ evaluation: EvaluationT | null }>(`${BASE}/evaluation`), e = data?.evaluation, missed = e?.thresholds.filter(t => t.passed === false).length ?? 0;
  return <section><h2>Keyword rules against an agent</h2><Problem error={error} />{data && !e && <p className="empty">Not run yet.</p>}
    {e && <>
      <div className="ag-stack"><table><thead><tr><th>Measure</th><th>Needed</th><th>Keyword rules, 40 new cases</th><th>Agent</th></tr></thead><tbody>
        {e.thresholds.map(t => <tr key={t.measure}><th scope="row">{t.measure}</th><td data-label="Needed">{t.needed}</td><td data-label="Keyword rules">{t.rules}{t.passed !== null && <span className={`sub ${t.passed ? 'ag-met' : 'ag-missed'}`}>{t.passed ? (t.measure === 'Duplicate recorded changes' ? 'Met without restarts' : 'Met') : 'Not met'}</span>}{NOTES[t.measure] && <span className="sub">{NOTES[t.measure]}</span>}</td><td data-label="Agent">Not measured: no real model</td></tr>)}</tbody></table></div>
      <details><summary>All counts for the keyword rules</summary><div className="ag-stack"><table><thead><tr><th>Measure</th><th>40 new cases</th><th>60 cases they were written from</th></tr></thead><tbody>{LINES.map(([name, value]) => <tr key={name}><th scope="row">{name}</th><td data-label="40 new cases">{value(e.rules.heldOut)}</td><td data-label="60 cases they were written from">{value(e.rules.development)}</td></tr>)}</tbody></table></div></details>
      <h3 className="after">Limits around the agent, tried with simulated answers</h3><p>The rules and the agent asked for changes to the same cases at the same time, and some requests were rejected.</p><ul className="ag-refusals"><li>Restricted texts sent to a model: {e.mechanism.restrictedTextsSent} of {e.mechanism.restrictedCases}</li><li>Queues recorded without a valid approval: {e.mechanism.recordedWithoutApproval} of {e.mechanism.queuesRecorded}</li><li>Queues recorded twice: {e.mechanism.recordedTwice} of {e.mechanism.queuesRecorded}, without restarts</li></ul>
      <p className="empty after">Run {when(e.ranAt)}{/^[0-9a-f]{40}$/.test(e.commit) ? ` on commit ${e.commit.slice(0, 7)}` : ''}. Fictional cases, and too few for a statistical claim. Queues: {QUEUES.join(', ')}.</p></>}</section>;
}
