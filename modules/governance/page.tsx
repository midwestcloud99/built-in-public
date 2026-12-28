import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type RequestError } from '../../apps/web/src/api.ts';
import type { ModulePageProps } from '../../apps/web/src/modules.ts';
import { Problem, Status, useLoad, when } from '../../apps/web/src/ui.tsx';
import type { Role } from '../../packages/contracts/index.ts';
import { ROLES } from '../../packages/contracts/roles.ts';
import type { AccessT, PersonT } from './contract.ts';
import { Agents } from './agents.tsx';
import { Approvals } from './approvals.tsx';
import { Policies } from './policies.tsx';

const BASE = '/modules/governance';
const title = (s: string) => s[0]!.toUpperCase() + s.slice(1);
async function newLink() {
  const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret)));
  return { url: `${location.origin}/platform/accept#${secret}`, tokenHash: [...hash].map(b => b.toString(16).padStart(2, '0')).join('') };
}
const RoleOptions = () => <>{ROLES.map(r => <option key={r} value={r}>{title(r)}</option>)}</>;

const PARTS = ['People', 'Policies', 'Agents', 'Approvals'] as const, READS = { People: 'membership.read', Policies: 'policy.read', Agents: 'agent.read', Approvals: 'approval.read' } as const;

export function GovernancePage({ can, session, refresh }: ModulePageProps) {
  const access = useLoad<AccessT>(can('membership.read') ? `${BASE}/access` : null);
  const [part, setPart] = useState<(typeof PARTS)[number]>(location.hash === '#approvals' && can('approval.read') ? 'Approvals' : can('membership.read') ? 'People' : 'Agents');
  const [error, setError] = useState<RequestError>(), [busy, setBusy] = useState(false), [note, setNote] = useState(''), [link, setLink] = useState<{ personId: string; name: string; url: string; until: string }>(), notice = useRef<HTMLDivElement>(null);
  // The button that was used may be gone, so focus goes to the result. That also brings it into view.
  useEffect(() => { if (note || error) notice.current?.focus(); }, [note, error]);
  const act = async (work: () => Promise<string>) => {
    setBusy(true); setError(undefined); setNote('');
    let done = true;
    try { setNote(await work()); } catch (x) { setError(x as RequestError); done = false; }
    setBusy(false); access.reload(); refresh();
    return done;
  };
  const invite = async (email: string, name: string, role: string) => {
    setLink(undefined);
    const { url, tokenHash } = await newLink(), { personId, expiresAt } = await api<{ personId: string; expiresAt: string }>('POST', `${BASE}/invitations`, { email, name, role, tokenHash });
    setLink({ personId, name, url, until: expiresAt });
    return '';
  };
  const submitInvite = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); const form = e.currentTarget, f = new FormData(form);
    void act(async () => { const r = await invite(String(f.get('email')), String(f.get('name')), String(f.get('role'))); form.reset(); return r; });
  };
  const stop = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const reason = new FormData(e.currentTarget).get('reason'); void act(async () => { await api('POST', `${BASE}/stop`, { reason }); return 'The platform is stopped.'; }); };
  const suspend = (p: PersonT) => {
    const invited = p.status === 'invited';
    if (confirm(invited ? `Withdraw the invitation for ${p.name}?` : `Suspend ${p.name}? They are signed out now, and work they started is stopped, and approvals they asked for or gave but nobody has used yet end. They can return only by a new invitation, with a new account.`))
      void act(async () => { await api('POST', `${BASE}/people/${p.id}/suspend`); return invited ? `The invitation for ${p.name} was withdrawn.` : `${p.name} is suspended.`; });
  };
  const s = access.data?.stop, mayInvite = can('membership.invite'), stopped = !!s?.stopped;
  return <><h1>Administration & Governance</h1>
    <div ref={notice} tabIndex={-1} className="notice"><Problem error={error ?? access.error} /><p role="status" className="note">{note}</p></div>
    {s && <section><h2>Stop switch</h2>
      {stopped ? <><p><Status value="stopped" />{s.by ? `by ${s.by}, ` : ''}{when(s.changedAt)}. {s.reason && `Reason: ${s.reason}`}</p>
        {s.byId === session.userId ? <p className="empty">You stopped the platform, so another admin or reviewer must resume it.</p>
          : can('platform.resume') && <button className="primary" disabled={busy} onClick={() => act(async () => { await api('POST', `${BASE}/resume`); return 'The platform is running again. Work that was cancelled has to be started again.'; })}>Resume the platform</button>}</>
        : <><p><Status value="running" /></p>{can('platform.stop') && <form className="propose" onSubmit={stop}><p>Stopping refuses new work and cancels queued and waiting work. Unused approvals end for good. People can still read records. Someone other than you has to resume it.</p>
          <label>Reason<input name="reason" required minLength={3} maxLength={300} /></label><button className="danger" disabled={busy}>Stop the platform</button></form>}</>}</section>}
    <div role="navigation" className="governance-parts" aria-label="Governance">{PARTS.filter(p => can(READS[p])).map(p => <button key={p} aria-current={part === p ? 'page' : undefined} onClick={() => { setPart(p); setNote(''); setError(undefined); }}>{p}</button>)}</div>
    {part === 'People' && access.data && <><section><h2>People</h2>
      {access.data && <div className="scroll people"><table><thead><tr><th>Name</th><th>Role</th><th>Status</th><th>Actions</th></tr></thead><tbody>
        {access.data.people.map(p => <tr key={p.id}><td>{p.name}<span className="sub">{p.email}</span></td><td>{title(p.role)}</td>
          <td>{p.retired ? <span className="empty">Account ended</span> : <Status value={p.status} />}{p.status === 'invited' && <span className="sub">{p.invitedUntil ? `Link ends ${when(p.invitedUntil)}` : 'Link has ended'}</span>}</td>
          <td>{p.id === session.userId ? <span className="empty">You. Another admin manages your access.</span> : <div className="actions wrap">
            {can('membership.change') && p.status === 'active' && <RoleForm key={p.role} person={p} busy={busy} change={role => act(async () => { await api('POST', `${BASE}/people/${p.id}/role`, { role }); return `${p.name} is now ${role}. They have to sign in again.`; })} />}
            {mayInvite && p.status !== 'active' && !p.retired && <button disabled={busy} onClick={() => { if (p.status === 'invited' || confirm(`Invite ${p.name} back? They get a new account. The old one keeps its records and cannot be used again.`)) void act(() => invite(p.email, p.name, p.role)); }}>{p.status === 'invited' ? 'New link' : 'Invite back'}<span className="sr"> for {p.name}</span></button>}
            {can('membership.suspend') && p.status !== 'suspended' && <button disabled={busy} onClick={() => suspend(p)}>{p.status === 'invited' ? 'Withdraw' : 'Suspend'}<span className="sr"> {p.name}</span></button>}
          </div>}</td></tr>)}</tbody></table></div>}
      {!can('membership.suspend') && <p className="empty">Only an admin can change people.</p>}</section>
    {link && access.data?.people.some(p => p.id === link.personId && p.status === 'invited') && <InvitationLink key={link.url} {...link} />}
    {mayInvite ? <section><h2>Invite someone</h2><form className="propose" onSubmit={submitInvite}>
      <label>Name<input name="name" required maxLength={120} autoComplete="off" /></label><label>Email<input name="email" type="email" required maxLength={254} autoComplete="off" /></label>
      <label>Role<select name="role" defaultValue="operator"><RoleOptions /></select></label><button className="primary" disabled={busy}>Create invitation link</button></form></section>
      : session.role === 'admin' && <p className="empty after">{stopped ? 'Inviting people and changing roles are paused while the platform is stopped. Suspending still works.' : 'The active policy does not allow inviting people.'}</p>}</>}
    {part === 'Agents' && <Agents can={can} session={session} busy={busy} act={act} />}
    {part === 'Approvals' && can('approval.read') && <Approvals can={can} session={session} busy={busy} act={act} stopped={session.platformStopped} />}
    {part === 'Policies' && can('policy.read') && <Policies can={can} session={session} busy={busy} act={act} />}</>;
}
function RoleForm({ person, busy, change }: { person: PersonT; busy: boolean; change: (r: Role) => void }) {
  const [role, setRole] = useState<Role>(person.role);
  return <><select aria-label={`Role for ${person.name}`} value={role} onChange={e => setRole(e.target.value as Role)}><RoleOptions /></select>
    <button disabled={busy || role === person.role} onClick={() => change(role)}>Change role<span className="sr"> for {person.name}</span></button></>;
}
function InvitationLink({ name, url, until }: { name: string; url: string; until: string }) {
  const [copy, setCopy] = useState<'done' | 'failed'>(), heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return <section className="invite-link"><h2 ref={heading} tabIndex={-1}>Invitation link for {name}</h2><p>Send it privately. It works once, until {when(until)}, and is not shown again.</p>
    <label>Link<input readOnly value={url} onFocus={e => e.currentTarget.select()} /></label>
    <button onClick={() => void navigator.clipboard.writeText(url).then(() => setCopy('done'), () => setCopy('failed'))}>Copy link</button>
    <p role="status" className="note">{copy === 'done' ? 'Copied.' : copy === 'failed' ? 'Copying did not work. Select the link and copy it yourself.' : ''}</p></section>;
}
