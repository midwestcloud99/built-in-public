import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../../apps/web/src/api.ts';
import type { ModulePageProps } from '../../apps/web/src/modules.ts';
import { ACTION_NAMES, Problem, Status, useLoad, when } from '../../apps/web/src/ui.tsx';
import { ROLES } from '../../packages/contracts/roles.ts';
import type { PoliciesT, PolicyVersionT } from './contract.ts';

const BASE = '/modules/governance/policies';
const title = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const actionName = (a: string) => ACTION_NAMES[a] ?? a;
const describe = (p: PolicyVersionT) => !p.changes ? 'Cannot be compared with the active policy.' : !p.changes.length ? 'Same permissions as the active policy, for the actions this version knows.' : p.changes.map(c => `${title(c.role)} ${c.added ? 'gains' : 'loses'} "${actionName(c.action)}"`).join('. ') + '.';
/** What restoring an older policy also grants, or no longer does. */
const rights = (list: PolicyVersionT['additions']) => list.map(a => `${title(a.role)} "${actionName(a.action)}"`).join(', ');
const extra = (p: PolicyVersionT) => (p.additions.length ? ` Restoring it also gives what the platform needs: ${rights(p.additions)}.` : '') + (p.removals.length ? ` Admins and operators may never approve, so restoring it does not give: ${rights(p.removals)}.` : '');
/** Rights the active policy gives that this one would end, although this version of the platform cannot say what they are for. */
const dropped = (active: PolicyVersionT | undefined, p: PolicyVersionT) => (active?.unknownActions ?? []).filter(a => !p.unknownActions.includes(a) && !(a in (p.allow ?? {})));
const lost = (active: PolicyVersionT | undefined, p: PolicyVersionT) => { const list = dropped(active, p); return list.length ? ` It also takes away rights this version of the platform does not know: ${list.join(', ')}.` : ''; };
/** A draft can also say, for the first time, that nobody has an action. */
const nobody = (missing: PoliciesT['missing'], p: PolicyVersionT) => { const list = p.status === 'draft' ? missing.filter(m => p.allow?.[m.action]?.length === 0) : []; return list.length ? ` It says that nobody has: ${list.map(m => `"${actionName(m.action)}"`).join(', ')}.` : ''; };
type Props = Pick<ModulePageProps, 'can' | 'session'> & { busy: boolean; act: (work: () => Promise<string>) => Promise<boolean> };

export function Policies({ can, session, busy, act }: Props) {
  const list = useLoad<PoliciesT>(BASE), active = list.data?.items.find(p => p.status === 'active');
  const [from, setFrom] = useState<PolicyVersionT>(), readable = active?.allow ? active.version : null, missing = list.data?.missing ?? [];
  const run = async (work: () => Promise<string>) => { const done = await act(work); list.reload(); return done; };
  const activate = (p: PolicyVersionT) => {
    if (confirm(`${p.status === 'draft' ? 'Activate' : 'Restore'} policy ${p.version}? It applies at once to everyone, and to queued work. ${describe(p)}${nobody(missing, p)}${lost(active, p)}${extra(p)}`))
      void run(async () => { await api('POST', `${BASE}/${p.id}/activate`, { replaces: readable }); return p.status === 'draft' ? `Policy ${p.version} is active.` : `Policy ${p.version} is restored.`; });
  };
  return <section><h2>Policies</h2>
    <Problem error={list.error} />
    {list.data && readable === null && <p className="problem">No active policy can be read, so almost everything is refused. A reviewer can restore an earlier one alone.</p>}
    {list.data && <div className="scroll people"><table><thead><tr><th>Policy</th><th>Status</th><th>Compared with the active policy</th><th>Actions</th></tr></thead><tbody>
      {list.data.items.map(p => <tr key={p.id}><td>Policy {p.version}{p.note && <span className="sub">{p.note}</span>}<span className="sub">{p.author ? `Drafted by ${p.author}` : 'Came with the platform'}{p.approver && `, activated by ${p.approver}`}</span></td>
        <td><Status value={p.status} /><span className="sub">{when(p.activatedAt ?? p.createdAt)}</span></td>
        <td>{p.status === 'active' ? 'This is the active policy.' : describe(p) + nobody(missing, p)}{p.problems.length > 0 ? <ul className="problems">{p.problems.map(x => <li key={x}>{x}</li>)}</ul> : p.status === 'draft' && <span className="sub">Passed its tests.</span>}{p.status !== 'active' && lost(active, p) && <span className="sub">{lost(active, p)}</span>}{extra(p) && <span className="sub">{extra(p)}</span>}</td>
        <td>{p.status === 'earlier' && p.allow && readable !== null && can('policy.draft') && <button disabled={busy} onClick={() => setFrom(p)}>Draft from this<span className="sr">: policy {p.version}</span></button>}
          {p.status !== 'active' && (p.status === 'draft' || readable === null) && can('policy.activate') && (p.authorId === session.userId ? <span className="empty">You wrote this, so someone else must activate it.</span>
          : p.problems.length ? <span className="empty">Cannot be activated.</span>
          : p.status === 'draft' && p.basedOn !== readable ? <span className="empty">Outdated: made from policy {p.basedOn}.</span>
          : <button disabled={busy} onClick={() => activate(p)}>{p.status === 'draft' ? 'Activate' : 'Restore'}<span className="sr"> policy {p.version}</span></button>)}</td></tr>)}</tbody></table></div>}
    {!!missing.length && active?.allow && <div className="problem"><p><strong>The active policy does not mention {missing.length === 1 ? '1 action' : `${missing.length} actions`} of this version, so nobody may use {missing.length === 1 ? 'it' : 'them'}.</strong> This happens when an earlier policy is used again after an upgrade. Nothing is given back by itself.</p>
      <ul>{missing.map(m => <li key={m.action}>{actionName(m.action)}: {m.from === null ? 'no earlier policy mentions it' : m.roles.length ? `${m.roles.join(', ')} in policy ${m.from}` : `nobody in policy ${m.from}`}</li>)}</ul>
      {!can('policy.draft') ? <p>An admin can draft a policy that adds them.</p> : !from && <><p>A draft can start with the roles listed here. You can change them before saving, and a reviewer must activate it.</p>
        <button disabled={busy} onClick={() => setFrom({ ...active, allow: { ...active.allow, ...Object.fromEntries(missing.map(m => [m.action, m.roles])) } })}>Draft with these actions</button></>}</div>}
    {can('policy.draft') && active?.allow && (from ? <Draft key={active.id + from.id + Object.keys(from.allow!).length} from={from} active={active} actions={list.data!.actions} busy={busy} cancel={() => setFrom(undefined)}
      save={async (note, allow, dropping) => { if (await run(async () => { const { version } = await api<{ version: number }>('POST', BASE, { note, basedOn: active.version, allow, dropping }); return `Policy ${version} is saved as a draft. A reviewer can activate it.`; })) setFrom(undefined); }} />
      : <p className="after"><button disabled={busy} onClick={() => setFrom(active)}>Draft a change</button></p>)}</section>;
}
function Draft({ from, active, actions, busy, cancel, save }: { from: PolicyVersionT; active: PolicyVersionT; actions: string[]; busy: boolean; cancel: () => void; save: (note: string, allow: Record<string, string[]>, dropping: string[]) => void }) {
  // What cannot be edited here comes from the active policy, whatever the draft starts from. An action that the start does not mention stays that way until someone ticks a box: only a person says "nobody".
  const [allow, setAllow] = useState<Record<string, string[]>>(() => Object.fromEntries([...Object.entries(active.allow!).filter(([a]) => !actions.includes(a)), ...Object.entries(from.allow!).filter(([a]) => actions.includes(a))])), heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const has = (from: Record<string, string[]>, a: string, r: string) => !!from[a]?.includes(r);
  const changed = actions.reduce((n, a) => n + ROLES.filter(r => has(allow, a, r) !== has(active.allow!, a, r)).length, 0), added = actions.filter(a => a in allow && !(a in active.allow!)).length;
  const submit = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); save(String(new FormData(e.currentTarget).get('note')), allow, active.unknownActions); };
  return <form className="drafting" onSubmit={submit}><h3 ref={heading} tabIndex={-1}>Draft from policy {from.version}</h3><p>Shaded boxes differ from the active policy. Only admins can invite people and change roles, so those are not listed. Admins and operators may never approve or activate anything.</p>
    <div className="scroll" tabIndex={0} role="group" aria-label="Permissions by role"><table className="policy-grid"><thead><tr><th scope="col">Action</th>{ROLES.map(r => <th scope="col" key={r}>{title(r)}</th>)}</tr></thead><tbody>
      {actions.map(a => <tr key={a}><th scope="row">{actionName(a)}{!(a in allow) && <span className="sub">Not mentioned</span>}</th>{ROLES.map(r => <td key={r} className={has(allow, a, r) !== has(active.allow!, a, r) ? 'changed' : undefined}><label><span className="sr">{title(r)} may use {actionName(a)}</span>
        <input type="checkbox" checked={has(allow, a, r)} onChange={e => { const on = e.currentTarget.checked; setAllow(now => ({ ...now, [a]: on ? [...(now[a] ?? []), r] : (now[a] ?? []).filter(x => x !== r) })); }} /></label></td>)}</tr>)}</tbody></table></div>
    <p role="status" className="sub">{changed === 1 ? '1 change' : `${changed} changes`}{added > 0 && `, ${added === 1 ? '1 action' : `${added} actions`} mentioned for the first time`}{active.unknownActions.length > 0 && `, and ${active.unknownActions.length} unknown ${active.unknownActions.length === 1 ? 'action' : 'actions'} dropped`}</p>
    {active.unknownActions.length > 0 && <><p className="problem">The active policy also gives rights to actions this version of the platform does not know. This draft cannot hold them, so nobody has them once it is active. Starting the newer version again does not bring them back.</p>
      <ul>{active.unknownActions.map(a => <li key={a} className="mono">{a}</li>)}</ul><label className="acknowledge"><input type="checkbox" required /> I have read which rights end</label></>}
    <label>Why is this needed?<input name="note" required minLength={3} maxLength={300} /></label>
    <div className="actions"><button className="primary" disabled={busy || !(changed || added || active.unknownActions.length)}>Save draft</button><button type="button" onClick={cancel}>Cancel</button></div></form>;
}
