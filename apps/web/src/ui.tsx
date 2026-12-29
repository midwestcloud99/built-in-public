// Shared by the portal shell and module pages.
import { useCallback, useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import type { SessionT } from '../../../packages/contracts/index.ts';
import { api, RequestError, SNAPSHOT } from './api.ts';

export const REASONS: Record<string, string> = {
  honey_token_touched: 'The text carried a honey token', secret_in_prompt: 'The text carried a secret', instruction_in_content: 'The text gave its reader orders',
  permitted: 'Permitted', role_not_permitted: 'Role not permitted', separation_of_duties: 'Needs a different person', initiative_not_approved: 'Initiative not approved',
  access_revoked: 'Access was removed', not_found: 'Record not in this organization', policy_unavailable: 'No active policy', policy_invalid: 'Policy not valid', attempts_exhausted: 'Retries used up', outcome_unknown: 'Nobody knows whether an outside call happened', call_refused: 'The other service refused', result_invalid: 'The other service gave an unusable answer', destination_not_allowed: 'Destination not allowed',
  not_awaiting_decision: 'Already decided', platform_stopped: 'Platform was stopped', not_stopped: 'Platform was not stopped', already_stopped: 'Platform was already stopped',
  cannot_invite: 'Address cannot be invited', link_already_used: 'Link was already created', same_role: 'Already had that role', access_ended: 'Access had already ended',
  already_active: 'Policy was already active', policy_not_ready: 'Policy did not pass its tests', policy_outdated: 'Draft was outdated', policy_drops_actions: 'Would drop rights without saying so', policy_changed: 'Active policy had changed', restore_needs_draft: 'Going back needs a draft', last_admin: 'Would leave no admin', policy_unchanged: 'Draft changed nothing',
  mapping_replaced: 'Proposal was replaced', files_changed: 'Waiting files had changed',
  approval_required: 'Waiting for a person to approve', approval_rejected: 'A person rejected the change', approval_expired: 'Approval ran out of time', approval_used: 'Already settled', approval_mismatch: 'Something changed after it was asked', approval_revoked: 'Access of the requester or approver changed', approval_not_yet_valid: 'Approval not valid yet', approval_not_used: 'The task did not make the approved change', record_restricted: 'Record is restricted', approval_too_long: 'Approval lasts too long',
  already_recorded: 'Already recorded', run_cancelled: 'Run was stopped', run_ended: 'The run ended', reason_required: 'No reason given', proposal_invalid: 'The change asked for was not valid', agent_not_active: 'Agent is not active',
  registration_incomplete: 'Agent has no owner or stop conditions', risk_tier_not_permitted: 'Risk tier prohibited', evaluation_missing: 'No passing test results', evaluation_changed: 'Test results had changed', version_changed: 'Active version had changed', risk_approval_required: 'Waiting for a risk approval',
  risk_approval_not_needed: 'Risk approval not needed', not_a_candidate: 'Not waiting for a decision', not_active: 'Agent was not active', not_owner: 'Not the owner', owner_active: 'Owner can still look after it', cannot_register: 'Agent could not be registered',
  tool_not_granted: 'Tool not granted', already_sorted: 'Case already has a queue', record_changed: 'Record changed after it was read', source_withdrawn: 'A procedure it used may no longer be read', no_source: 'No source the asker may read', no_model_answer: 'The model gave no answer', time_limit: 'Took too long',
  invitation_invalid: 'Invitation not valid', invalid_role: 'No such role', facts_missing: 'A needed fact could not be confirmed',
  not_on_access_list: 'Role not on the document\'s access list', would_lose_access: 'Would remove their own access', document_changed: 'Document had changed', classification_unknown: 'Classification not known', too_many_documents: 'Named too many documents', not_for_models: 'Restricted text is not for models',
  model_not_approved: 'Model not approved', no_model_for_label: 'No model may read this label', already_off: 'Rule was already off', already_requested: 'Already waiting for a second person', retirement_requested: 'Retirement already waiting for a second person', model_not_granted: 'Model not granted', classification_exceeds_grant: 'Data too sensitive for this model', fallback_wider_than_original: 'Fallback would have wider access', input_too_long: 'Text too long for this model', invalid_arguments: 'Request not valid', rate_limited: 'Too many requests in a minute', budget_exhausted: 'No budget left, or none set', budget_changed: 'Budget had changed', already_withdrawn: 'Model was already withdrawn', already_listed: 'An approved model has the same name and version', fallback_not_ready: 'Fallback not usable', too_many_proposals: 'Too many open proposals',
  checks_not_passed: 'Tests, typecheck and build have not all passed', breaking_not_stated: 'Contract changes were not stated', breaking_not_accepted: 'Contract changes were not accepted', not_author: 'Not the author', evidence_changed: 'Evidence had changed', release_changed: 'Release details had changed', contract_changed: 'Contract had changed', baseline_replaced: 'Another release was approved first', commit_listed: 'Commit already has a release', too_many_candidates: 'Too many open candidates', too_much_evidence: 'Too much evidence from one person',
  evidence_missing: 'A needed result is missing', rules_not_met: 'Published rules do not support it', nothing_funded: 'Nothing was funded', case_not_approved: 'Investment case not approved', case_changed: 'Investment case had changed', cost_not_removed_yet: 'Cost not removed yet', duplicate_cost: 'Cost already counted', review_changed: 'Evidence had changed', baseline_missing: 'No baseline records', baseline_unreconciled: 'Baseline records do not add up', baseline_changed: 'Baseline had changed',
  exceeds_baseline: 'Claims more time than the records hold', no_net_benefit: 'Forecast shows no net benefit', duplicate_benefit: 'Benefit already claimed', too_many_costs: 'Too many open cost claims',
};
/** What each kind of run does, so two runs of one initiative can be told apart. A test asks for a name for every task. */
export const TASK_NAMES: Record<string, string> = { case_intake: 'Count cases by category', 'ai-infrastructure.test_request': 'Model test request', 'agents.triage': 'Sort a case with an agent', 'agents.triage_by_rules': 'Sort a case with keyword rules', 'agents.answer': 'Answer a question from the library', 'agents.match': 'Recommend whether two records are the same party', 'agents.brief': 'Write the weekly brief' };
export const ACTION_NAMES: Record<string, string> = { 'initiative.read': 'View initiative', 'initiative.create': 'Propose initiative', 'initiative.approve': 'Approve initiative', 'run.read': 'View run', 'run.start': 'Start run', 'decision.read': 'View decisions',
  'membership.read': 'View people', 'membership.invite': 'Invite person', 'membership.accept': 'Accept invitation', 'membership.change': 'Change role', 'membership.suspend': 'Suspend person', 'platform.stop': 'Stop platform', 'platform.resume': 'Resume platform',
  'policy.read': 'View policies', 'policy.draft': 'Draft policy', 'policy.activate': 'Activate policy',
  'data.read': 'View cases', 'data.import': 'Import cases', 'mapping.propose': 'Propose column mapping', 'mapping.approve': 'Approve column mapping',
  'agent.read': 'View agents', 'agent.register': 'Register agent', 'agent.approve_risk': 'Approve agent risk', 'agent.activate': 'Activate agent', 'agent.suspend': 'Suspend agent',
  'document.read': 'Read document', 'library.read': 'View document list', 'document.manage': 'Manage document',
  'model.read': 'View models', 'model.propose': 'Propose model', 'model.approve': 'Approve model', 'model.withdraw': 'Withdraw model', 'model.test': 'Test model', 'budget.set': 'Set model budget',
  'release.read': 'View releases', 'release.propose': 'Propose release', 'release.report': 'Report release evidence', 'release.approve': 'Approve release', 'release.turn_down': 'Turn down release',
  'approval.read': 'View approvals', 'approval.decide': 'Decide approval',
  'case.triage': 'Triage case', 'case.record_queue': 'Record a case\'s queue', 'tool.call': 'Agent uses a tool', 'model.call': 'Agent asks a model',
  'investment.read': 'View investment case', 'investment.propose': 'Propose investment case or removed cost', 'investment.approve': 'Approve investment case or removed cost', 'investment.decide': 'Decide scale, redesign or stop' };
export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' }), num = (x: number) => x.toLocaleString('en-US');
/** Whole minutes since a time, never fewer than none. `whole` is how a page makes them whole. */
export const minutesSince = (iso: string, now = Date.now(), whole: (x: number) => number = Math.floor) => Math.max(0, whole((now - Date.parse(iso)) / 60_000));
/** How long something has sat, as a class name: under 10 minutes, 10 to 30, or over 30. */
export const age = (m: number) => m > 30 ? 'late' : m >= 10 ? 'slow' : 'fresh';
/** Minutes as words. A page says how hours and days are made whole, what follows the unit, and what under a minute is called. */
export const agoWords = (m: number, whole: (x: number) => number = Math.floor, after = '', none?: string) => none !== undefined && m < 1 ? none : m < 60 ? `${m} min${after}` : m < 1440 ? `${whole(m / 60)} h${after}` : `${whole(m / 1440)} d${after}`;

let go = (_path: string) => {};
export const navigate = (path: string) => go(path);
/** The portal shell sets how navigation works, once. */
export const onNavigate = (how: typeof go) => { go = how; };
export function Link({ to, children, current, title }: { to: string; children: ReactNode; current?: boolean; title?: string }) {
  const click = (e: MouseEvent) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); navigate(to); };
  return <a href={to} title={title} onClick={click} aria-current={current ? 'page' : undefined}>{children}</a>;
}
/** One part of a module's dashboard: a heading, what stands beside it, and what it holds. */
export const Card = ({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) => <section><div className="card-head"><h2>{title}</h2>{aside}</div>{children}</section>;
export const Status = ({ value }: { value: string }) => <span className={`status ${value}`}>{value[0]!.toUpperCase() + value.slice(1)}</span>;

/** A null path loads nothing, for something this person may not read. `poll` says whether to load again, or after how many milliseconds. */
export function useLoad<T>(path: string | null, poll?: (data: T) => boolean | number) {
  const [data, setData] = useState<T>(), [error, setError] = useState<RequestError>(), [tick, setTick] = useState(0);
  const pollRef = useRef(poll); pollRef.current = poll;
  useEffect(() => {
    if (path === null) return;
    let live = true, timer: ReturnType<typeof setTimeout>;
    const load = () => api<T>('GET', path).then(d => { if (!live) return; setData(d); setError(undefined); const again = !SNAPSHOT && pollRef.current?.(d); /* A recorded answer never changes, so the public copy does not ask again. */ if (again) timer = setTimeout(load, again === true ? 700 : again); }, e => { if (live) setError(e); });
    void load();
    return () => { live = false; clearTimeout(timer); };
  }, [path, tick]);
  return { data, error, reload: useCallback(() => setTick(t => t + 1), []) };
}
/** Started for local work, the server lets the portal enter as any of its synthetic people. This does `work` as whoever holds `role` in the same company, and comes back to the person who was looking.
 * The list of people carries no id, so that person is the one with the session's name and role. `to` ends the sentence shown when nobody holds the role. */
export async function actAs<T>(session: Pick<SessionT, 'name' | 'role' | 'tenantName'>, role: string, work: () => Promise<T>, to = 'do it'): Promise<T> {
  const { items } = await api<{ items: { email: string; name: string; role: string; organization: string }[] }>('GET', '/open/people'), mine = items.filter(x => x.organization === session.tenantName);
  const other = mine.find(x => x.role === role), me = mine.find(x => x.name === session.name && x.role === session.role) ?? mine.find(x => x.role === session.role);
  if (!other || !me) throw new RequestError(409, { code: 'conflict', reason: 'conflict', message: `No ${role} to ${to}.`, correlationId: '' });
  await api('POST', '/open/session', { email: other.email }); try { return await work(); } finally { await api('POST', '/open/session', { email: me.email }); }
}
export function Problem({ error }: { error?: RequestError }) {
  if (!error) return null;
  return <div className="problem" role="alert"><p>{error.message}</p>
    {error.detail.runId && <p><Link to={`/platform/runs/${error.detail.runId}`}>View the refused run</Link></p>}
    {error.detail.correlationId && <p className="ref">Correlation ID {error.detail.correlationId}</p>}</div>;
}

/** A read-only metric. The tile shows only its label and value; evidence and navigation are available on demand. */
export function Metric({ label, value, detail, target, tab, onExplore, className, valueClass }: { label: ReactNode; value: ReactNode; detail: ReactNode; target?: string; tab?: string; onExplore?: () => void; className?: string; valueClass?: string }) {
  const dialog = useRef<HTMLDialogElement>(null), title = useId(), trigger = useRef<HTMLButtonElement>(null), navigating = useRef(false);
  const close = () => dialog.current?.close();
  const explore = () => {
    navigating.current = true;
    close();
    if (onExplore) { onExplore(); return; }
    if (tab) {
      const button = Array.from(document.querySelectorAll<HTMLButtonElement>('.module-tabs button')).find(b => b.textContent?.trim() === tab);
      button?.click(); button?.focus();
    }
    if (target) requestAnimationFrame(() => {
      const heading = Array.from(document.querySelectorAll<HTMLElement>('main h2, main h3')).find(h => !h.closest('dialog') && h.textContent?.trim().startsWith(target));
      if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); heading.scrollIntoView({ block: 'start', behavior: 'instant' }); }
    });
  };
  return <div className={`metric-cell${className ? ' ' + className : ''}`}>
    <button ref={trigger} type="button" className="metric-tile" aria-haspopup="dialog" title="View metric details" onClick={() => { navigating.current = false; dialog.current?.showModal(); }}><span>{label}</span><strong className={valueClass}>{value}</strong><svg aria-hidden="true" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 18l6-6-6-6" /></svg></button>
    <dialog className="metric-dialog" ref={dialog} aria-labelledby={title} onClose={() => { if (!navigating.current) trigger.current?.focus(); }} onClick={e => { if (e.target === e.currentTarget) close(); }}>
      <div className="metric-dialog-content"><div className="metric-dialog-head"><h2 id={title}>{label}</h2><button type="button" className="metric-close" aria-label="Close metric details" onClick={close}>×</button></div><p className={`metric-dialog-value${valueClass ? ' ' + valueClass : ''}`}>{value}</p><div className="metric-detail">{detail}</div>
      {(target || tab || onExplore) && <button type="button" className="metric-explore primary" onClick={explore}>{tab ? 'View ' + tab.toLowerCase() : 'View supporting records'}</button>}</div>
    </dialog>
  </div>;
}
