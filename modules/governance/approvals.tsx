import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api } from '../../apps/web/src/api.ts';
import type { ModulePageProps } from '../../apps/web/src/modules.ts';
import { ACTION_NAMES, Link, Problem, REASONS, Status, useLoad, when } from '../../apps/web/src/ui.tsx';
import { visible } from '../../packages/module-kit/visible.ts';
import type { ApprovalsT, ApprovalT } from './contract.ts';

const BASE = '/modules/governance/approvals';
type Props = Pick<ModulePageProps, 'can' | 'session'> & { busy: boolean; stopped: boolean; act: (work: () => Promise<string>) => Promise<boolean> };
const permission = (a: ApprovalT) => ACTION_NAMES[a.action] ?? a.action;
/** What will be done. Several changes can use the same permission, so its name alone would not tell them apart. */
const nameOf = (a: ApprovalT) => a.change?.title ?? permission(a);
const shown = (v: unknown) => visible(typeof v === 'string' ? v : JSON.stringify(v, null, 2));

/** "case_id" and "caseId" read as "Case id". If two fields would then look the same, all keep the names they have, so nobody mistakes one for the other. */
export function labelsOf(fields: string[]): string[] {
  const names = fields.map(f => { const words = f.replace(/([a-z0-9])([A-Z])/g, (_, a, b) => `${a} ${b.toLowerCase()}`).replaceAll('_', ' ').trim(); return visible(words && words[0]!.toUpperCase() + words.slice(1)); });
  return new Set(names.map(n => n.toLowerCase())).size === fields.length && names.every(Boolean) ? names : fields.map(visible);
}

export function Approvals({ can, session, busy, stopped, act }: Props) {
  // Requests arrive and end while someone looks at the page.
  const list = useLoad<ApprovalsT>(BASE, () => 5000), [open, setOpen] = useState<string>(), me = session.userId, { waiting, more, mine, settled } = list.data ?? {};
  const decide = async (a: ApprovalT, approve: boolean, reason: string) => {
    if (await act(async () => { await api('POST', `${BASE}/${a.id}/decide`, { approve, reason, payloadHash: a.payloadHash }); return approve ? useless(a) ? 'Approved. The run ends without a change, because of the agent\'s model.' : 'Approved. The run now makes this change, unless something has changed since it was asked.' : 'Rejected. Nothing was changed.'; })) setOpen(undefined);
    list.reload();
  };
  return <><section><h2>Approvals</h2>
    {stopped && <p>The platform is stopped, so nothing can be approved.</p>}<Problem error={list.error} /></section>
    {waiting && <section><h3 className="approval-heading">Waiting for a decision</h3>
      {!waiting.length && <p className="empty">Nothing is waiting.</p>}
      {waiting.map(a => <Card key={a.id} a={a}>
        {a.requestedById === me ? <p className="empty">You asked for this, so someone else must decide.</p> : a.agent?.authorId === me ? <p className="empty">You wrote this version of the agent, so someone else must decide.</p>
          : a.agent?.ownerId === me ? <p className="empty">You own this agent, so someone else must decide.</p>
          : can('approval.decide') && (open === a.id ? <DecideForm a={a} busy={busy} cancel={() => setOpen(undefined)} decide={(yes, reason) => void decide(a, yes, reason)} />
            : <button disabled={busy} onClick={() => setOpen(a.id)}>Decide<span className="sr">: {nameOf(a)} for {a.requestedBy}, asked {when(a.requestedAt)}</span></button>)}</Card>)}
      {more!.map(m => <p key={m.requestedBy} className="empty">{m.count} more from {m.requestedBy}. They appear as these are decided.</p>)}</section>}
    {mine && <section><h3 className="approval-heading">What I asked for</h3>{!mine.length && <p className="empty">You have not asked for anything.</p>}{mine.map(a => <Card key={a.id} a={a} folded />)}</section>}
    {settled && <section><h3 className="approval-heading">Decided or ended</h3>{!settled.length && <p className="empty">Nothing has been decided yet.</p>}{settled.map(a => <Card key={a.id} a={a} folded />)}</section>}</>;
}
/** Said before anyone decides, because approving would look as if it did something. */
export const useless = (a: Pick<ApprovalT, 'missingModels' | 'status'>) => { const m = a.missingModels ?? []; return m.length ? `The agent's ${m.length > 1 ? 'models' : 'model'} ${m.map(visible).join(' and ')} ${m.length > 1 ? 'are' : 'is'} withdrawn or not approved for it, so ${a.status === 'waiting' ? 'approving this changes nothing' : 'this changes nothing'}.` : null; };
const NOTE: Partial<Record<ApprovalT['status'], string>> = { approved: 'Not used yet.', used: 'The change was made.', rejected: 'Nothing was changed.', expired: 'It ran out of time. Nothing was changed.' };
function Card({ a, folded, children }: { a: ApprovalT; folded?: boolean; children?: ReactNode }) {
  const labels = labelsOf(Object.keys(a.payload));
  const details = <><dl><div><dt>Record</dt><dd className="mono">{a.recordId}</dd></div>{Object.entries(a.payload).map(([k, v], i) => <div key={k}><dt>{labels[i]}</dt><dd className="approval-text">{shown(v)}</dd></div>)}</dl>
    {a.source !== null && <><p><strong>Original text it is based on</strong></p><p className="approval-text approval-source">{visible(a.source)}</p></>}
    {a.sourceHidden && <p className="empty">The original text is no longer shown, because the record is now restricted.</p>}
    <details><summary>What this approval is tied to<span className="sr">: {nameOf(a)} for {a.requestedBy}</span></summary><p>Permission used: {permission(a)}. Policy version {a.policyVersion}. {a.agent ? `Proposed by ${a.agent.name}, version ${a.agent.version}.` : 'No agent was involved.'}</p><p className="ref">Record revision {a.revision}</p><p className="ref">Fingerprint {a.payloadHash}</p></details></>;
  return <article className="approval-card"><h4>{nameOf(a)} <Status value={a.status} /></h4>
    <p>Asked by {a.requestedBy}{a.agent && ` through the agent ${a.agent.name}`}, {when(a.requestedAt)}, for <Link to={`/platform/runs/${a.runId}`}>{a.initiativeTitle}</Link>. {a.status === 'waiting' && <strong>Ends {when(a.expiresAt)}.</strong>}</p>
    {a.approver && <p>{a.status === 'rejected' ? 'Rejected' : 'Approved'} by {a.approver}, {when(a.decidedAt!)}: {a.reason}</p>}
    {a.status === 'void' ? <p>Void: {(REASONS[a.voidReason!] ?? a.voidReason!)}. Nothing was changed.</p> : NOTE[a.status] && <p>{NOTE[a.status]}</p>}
    {useless(a) && <div className="problem"><p><strong>{useless(a)}</strong></p></div>}
    {folded ? <details><summary>The change<span className="sr">: {nameOf(a)}, asked {when(a.requestedAt)}</span></summary>{details}</details> : details}{children}</article>;
}
function DecideForm({ a, busy, cancel, decide }: { a: ApprovalT; busy: boolean; cancel: () => void; decide: (approve: boolean, reason: string) => void }) {
  const heading = useRef<HTMLHeadingElement>(null); useEffect(() => heading.current?.focus(), []);
  const submit = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); decide((e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'approve', String(new FormData(e.currentTarget).get('reason'))); };
  return <form className="propose after" onSubmit={submit}><h5 ref={heading} tabIndex={-1}>Your decision</h5><p>{useless(a) ? 'Either decision ends the run without a change.' : `If you approve, exactly the change shown above is made for ${a.requestedBy}, and nothing else.`}</p>
    <label>Reason<input name="reason" aria-describedby="reason-hint" required minLength={3} maxLength={300} autoComplete="off" /></label>
    <p id="reason-hint" className="sub">Do not quote the record. Your reason is kept, and stays readable even if the record becomes restricted.</p>
    <div className="actions wrap"><button className="primary" value="approve" disabled={busy}>Approve</button><button className="danger" value="reject" disabled={busy}>Reject</button><button type="button" onClick={cancel}>Cancel</button></div></form>;
}
