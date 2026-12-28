import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type RequestError } from '../../apps/web/src/api.ts';
import type { ModulePageProps } from '../../apps/web/src/modules.ts';
import { Problem, useLoad, when } from '../../apps/web/src/ui.tsx';
import type { ContractT, EvidenceT, FindingsT, ReleaseDetailT, ReleaseT } from './contract.ts';
import { Impact, ReleasePath, RouteMap } from './visuals.tsx';
import './page.css';

const BASE = '/modules/engineering';
type Comparison = FindingsT & { from: ContractT; to: ContractT };
type Act = (work: () => Promise<string>) => Promise<boolean>;
const LEVELS = { breaking: 'Breaks callers', not_checked: 'Not checked', compatible: 'Compatible' };
const STATUS: Record<ReleaseT['status'], string> = { proposed: 'Waiting for approval', approved: 'Approved', turned_down: 'Turned down' };
const KINDS: Record<EvidenceT['kind'], string> = { contract: 'Contract', database: 'Database changes', tests: 'Tests', typecheck: 'Typecheck', build: 'Build', other: 'Other check' };
const short = (id: string) => id.slice(0, 8);
const nameOf = (k: ContractT) => k.source === 'running' ? `Running now, ${k.version}, ${short(k.hash)}` : `${k.source === 'pinned' ? 'Before this module' : 'Kept with a release'}, ${k.version}, ${short(k.hash)}${k.commit ? `, commit ${short(k.commit)}` : ''}`;
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function EngineeringPage({ can, session }: ModulePageProps) {
  const contracts = useLoad<{ items: ContractT[] }>(`${BASE}/contracts`), releases = useLoad<{ items: ReleaseT[] }>(`${BASE}/releases`);
  const [chosen, setOpen] = useState<string | null>(), [tick, setTick] = useState(0);
  const [error, setError] = useState<RequestError>(), [busy, setBusy] = useState(false), [note, setNote] = useState(''), result = useRef<HTMLDivElement>(null);
  // The button that was used may be gone, so focus goes to the result. That also brings it into view.
  useEffect(() => { if (note || error) result.current?.focus(); }, [note, error]);
  const act: Act = async work => {
    setBusy(true); setError(undefined); setNote(''); let done = true;
    try { setNote(await work()); } catch (x) { setError(x as RequestError); done = false; }
    setBusy(false); contracts.reload(); releases.reload(); setTick(t => t + 1);
    return done;
  };
  const items = releases.data?.items ?? [], running = contracts.data?.items[0], approved = items.find(r => r.status === 'approved');
  // The first release is open until someone chooses, so that its path is seen at once.
  const open = chosen === undefined ? items.find(r => r.status !== 'turned_down')?.id : chosen;
  const list = (title: string, rows: ReleaseT[]) => !!rows.length && <><h3>{title}</h3>{rows.map(r => <Card key={r.id} r={r} open={open === r.id} toggle={() => setOpen(open === r.id ? null : r.id)} tick={tick} can={can} me={session.userId} busy={busy} act={act} />)}</>;
  return <div className="eng"><h1>Engineering and DevOps</h1>
    
    <Problem error={contracts.error ?? releases.error} />
    <div className="eng-result" ref={result} tabIndex={-1}>{note && <p role="status">{note}</p>}<Problem error={error} /></div>
    {contracts.data && <Compare contracts={contracts.data.items} />}
    <section><h2>Releases</h2>
      {releases.data && !items.length && <p className="empty">No releases recorded yet. {can('release.propose') ? 'Propose the first one below.' : 'An operator can propose the first one.'}</p>}
      {list('Waiting for approval', items.filter(r => r.status === 'proposed'))}{list('Approved, newest first', items.filter(r => r.status === 'approved'))}
      {items.some(r => r.status === 'turned_down') && <details><summary>Turned down</summary>{list('Turned down, newest first', items.filter(r => r.status === 'turned_down'))}</details>}
      {can('release.propose') && running && <Propose key={`${running.hash} ${approved?.id}`} running={running} approved={approved} busy={busy} act={act} opened={setOpen} />}</section>
    </div>;
}

function Changes({ c }: { c: FindingsT }) {
  const table = (rows: FindingsT['findings']) => <div className="eng-table"><table><thead><tr><th>Result</th><th>Where</th><th>What changed</th></tr></thead><tbody>{rows.map((f, i) => <tr key={i}>
    <td data-label="Result"><span className={`status eng-${f.level}`}>{LEVELS[f.level]}</span></td><td data-label="Where">{f.where}{f.at && <span className="sub">{f.at}</span>}</td><td data-label="What changed">{f.message}</td></tr>)}</tbody></table></div>;
  const serious = c.findings.filter(f => f.level !== 'compatible'), fine = c.findings.filter(f => f.level === 'compatible'), all = c.breaking + c.notChecked + c.compatible;
  return <><p><strong>{!all ? 'Nothing that callers rely on changed.' : `${count(c.breaking, 'change breaks', 'changes break')} callers, ${c.notChecked} could not be checked, ${c.compatible} ${c.compatible === 1 ? 'is' : 'are'} compatible.`}</strong>{!!c.notChecked && ' A person has to look at those that could not be checked.'}</p>
    {all > c.findings.length && <p>The first {c.findings.length} of {all} are listed.</p>}
    {!!serious.length && <Impact findings={serious} />}{!!c.routes?.length && all > 0 && <RouteMap routes={c.routes} />}{!!fine.length && <details><summary>Compatible changes</summary>{table(fine)}</details>}</>;
}

function Compare({ contracts }: { contracts: ContractT[] }) {
  const [pair, setPair] = useState<string>(), { data, error } = useLoad<Comparison>(`${BASE}/comparison${pair ?? ''}`), head = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (pair && data) head.current?.focus(); }, [pair, data]);
  const submit = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const f = new FormData(e.currentTarget); setPair(`?from=${f.get('from')}&to=${f.get('to')}`); };
  const options = contracts.map(k => <option key={k.hash} value={k.hash}>{nameOf(k)}</option>);
  return <section><h2>Would a new version break callers?</h2>
    
    <Problem error={error} />
    {data && <><form className="propose" onSubmit={submit}><label>Older contract<select name="from" defaultValue={data.from.hash}>{options}</select></label><label>Newer contract<select name="to" defaultValue={data.to.hash}>{options}</select></label><button>Compare</button></form>
      <div className="eng-card"><h3 ref={head} tabIndex={-1}>From {data.from.version} ({short(data.from.hash)}) to {data.to.version} ({short(data.to.hash)})</h3>
        {data.from.hash !== data.to.hash && data.from.version === data.to.version && <p>Both files say version {data.to.version}, but they are not the same. The hash tells them apart.</p>}<Changes c={data} /></div></>}</section>;
}

function Propose({ running, approved, busy, act, opened }: { running: ContractT; approved?: ReleaseT; busy: boolean; act: Act; opened: (id: string) => void }) {
  const { data } = useLoad<Comparison>(approved ? `${BASE}/comparison?from=${approved.contractHash}&to=${running.hash}` : null), risky = !!data && data.breaking + data.notChecked > 0;
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); const form = e.currentTarget, f = new FormData(form);
    if (await act(async () => { const r = await api<ReleaseT>('POST', `${BASE}/releases`, { commit: String(f.get('commit')).trim(), summary: f.get('summary'), contractHash: running.hash, breakingStatement: String(f.get('statement') ?? '').trim() || null }); opened(r.id); return `Commit ${short(r.commit)} is proposed. Report its test results next. Someone who did not work on it must approve it.`; })) form.reset();
  };
  return <details><summary>Propose a release</summary><form className="propose" onSubmit={submit}>
    <p>This records the version this server runs now: contract {running.version}, SHA-256 <span className="mono">{running.hash}</span>.</p>
    <label>Commit<input name="commit" required pattern="\s*[0-9a-f]{40}\s*" title="The full commit ID, 40 characters" autoComplete="off" spellCheck={false} /><span className="eng-hint">The full ID, from <span className="mono">git rev-parse HEAD</span>. The platform cannot check it.</span></label>
    <label>What changed<input name="summary" required minLength={3} maxLength={200} /></label>
    {risky && <><p><strong>{count(data.breaking, 'change')} since the last approved release would break callers, and {data.notChecked} could not be checked.</strong></p><Impact findings={data.findings.filter(f => f.level !== 'compatible')} />
      <label>What callers have to do<textarea name="statement" required minLength={10} maxLength={1000} rows={3} /></label></>}
    <button className="primary" disabled={busy || (!!approved && !data)}>Propose release</button></form></details>;
}

type CardProps = { r: ReleaseT; open: boolean; toggle: () => void; tick: number; can: ModulePageProps['can']; me: string; busy: boolean; act: Act };
function Card({ r, open, toggle, tick, can, me, busy, act }: CardProps) {
  return <div className="eng-card"><h3>{r.summary}</h3><p className="meta"><span className={`status ${r.status}`}>{STATUS[r.status]}</span>Commit <span className="mono">{r.commit}</span>. Contract {r.contractVersion}, {short(r.contractHash)}.
    {' '}Proposed by {r.author} on {when(r.createdAt)}.{r.decidedAt && ` ${r.status === 'approved' ? 'Approved' : 'Turned down'} by ${r.decidedBy} on ${when(r.decidedAt)}.`}</p>
    <button aria-expanded={open} onClick={toggle}>{open ? 'Hide' : 'Show'} evidence and details<span className="sr"> for {r.summary}</span></button>
    {open && <Detail id={r.id} tick={tick} can={can} me={me} busy={busy} act={act} />}</div>;
}

function Detail({ id, tick, can, me, busy, act }: { id: string; tick: number; can: ModulePageProps['can']; me: string; busy: boolean; act: Act }) {
  const { data: r, error, reload } = useLoad<ReleaseDetailT>(`${BASE}/releases/${id}`), first = useRef(tick);
  useEffect(() => { if (tick !== first.current) reload(); }, [tick, reload]);
  if (!r) return error ? <Problem error={error} /> : <p>Loading…</p>;
  const waiting = r.status === 'proposed', risky = !!r.comparison && r.comparison.breaking + r.comparison.notChecked > 0, worked = r.contributorIds.includes(me);
  const missing = (['tests', 'typecheck', 'build'] as const).filter(k => !r.evidence.some(e => e.kind === k && e.current && e.outcome === 'passed')).map(k => KINDS[k].toLowerCase());
  const warnings = r.evidence.filter(e => e.kind === 'other' && e.outcome === 'failed'), down = can('release.turn_down') && (can('release.approve') || r.authorId === me);
  return <><Problem error={error} />
    <ReleasePath r={r} />
    <h4>Evidence</h4><p>The commit ID is what {r.author} typed. To check it, run <span className="mono">git show {short(r.commit)}:packages/contracts/openapi.json | sha256sum</span> yourself. It should give <span className="mono">{r.contractHash}</span>.</p>
    <div className="eng-table"><table><thead><tr><th>Check</th><th>Result</th><th>Source</th><th>Details</th></tr></thead><tbody>{r.evidence.map(e => <tr key={e.id}>
      <td data-label="Check">{KINDS[e.kind]}{!e.current && <span className="sub">Replaced by a newer result</span>}</td>
      <td data-label="Result"><span className={`status eng-${e.outcome}`}>{e.outcome === 'recorded' ? 'Recorded' : e.outcome === 'passed' ? 'Passed' : 'Failed'}</span>{e.passed !== null && <span className="sub">{e.passed} passed, {e.failed} failed, {e.skipped} skipped</span>}</td>
      <td data-label="Source">{e.reportedBy ? <>Reported by {e.reportedBy}<span className="sub">Not checked by the platform</span></> : 'Seen by the platform'}<span className="sub">{when(e.createdAt)}</span></td>
      <td data-label="Details">{e.command && <span className="mono">{e.command}</span>}{e.note && <span className="sub">{e.note}</span>}{r.approvedEvidence && !r.approvedEvidence.includes(e.id) && <span className="sub">Not seen by the approver</span>}</td></tr>)}</tbody></table></div>
    {waiting && can('release.report') && <Report id={r.id} busy={busy} act={act} />}
    <h4>Changes for callers</h4>{r.comparison ? <Changes c={r.comparison} /> : <p>No release was approved before this one, so there was nothing to compare it with. Nobody has checked whether it breaks callers.</p>}
    {r.breakingStatement && <><p>What {r.author} says callers have to do:</p><p className="eng-quote">{r.breakingStatement}</p></>}{r.acceptedBreaking && <p>{r.decidedBy} accepted this explicitly.</p>}
    <Undo r={r} />
    {waiting && (can('release.approve') || down) && <><h4>Decision</h4>
      {can('release.approve') && (worked ? <p>You worked on this release, so someone else must approve it.</p> : missing.length ? <p>It cannot be approved yet. Still needed as passed: {missing.join(', ')}.</p>
        // A new version of what there is to read clears the box that was ticked for the old one.
        : <form key={r.seen} onSubmit={e => { e.preventDefault(); const accept = new FormData(e.currentTarget).get('accept') === 'on'; void act(async () => { await api('POST', `${BASE}/releases/${r.id}/approve`, { seen: r.seen, evidenceIds: r.evidence.map(x => x.id), acceptBreaking: accept }); return `Commit ${short(r.commit)} is approved. Nothing was deployed.`; }); }}>
          {risky && <label className="eng-check"><input type="checkbox" name="accept" required />I accept the changes above that break callers, or that could not be checked.</label>}
          {!!warnings.length && <div className="problem"><p><strong>{count(warnings.length, 'other check was', 'other checks were')} reported as failed.</strong> This does not stop an approval, so decide whether it should.</p><ul>{warnings.map(w => <li key={w.id}><span className="mono">{w.command}</span>{w.note && `: ${w.note}`}</li>)}</ul></div>}
          <p>You approve this commit and contract, on the {count(r.evidence.length, 'result')} listed above.</p><button className="primary" disabled={busy}>Approve release</button></form>)}
      {down && <p className="actions"><button disabled={busy} onClick={() => act(async () => { await api('POST', `${BASE}/releases/${r.id}/turn-down`); return `Commit ${short(r.commit)} is turned down.`; })}>{r.authorId === me ? 'Take back' : 'Turn down'}</button></p>}</>}</>;
}

function Undo({ r: { rollback: u } }: { r: ReleaseDetailT }) {
  if (!u.target) return <><h4>If this has to be undone</h4><p><strong>There is no earlier approved release to go back to.</strong></p></>;
  return <><h4>If this has to be undone</h4>
    <p>The version to restore is commit <span className="mono">{u.target.commit}</span>, contract {u.target.contractVersion}, approved on {when(u.target.approvedAt)}. Someone has to do that by hand. This platform cannot restore a version, and it has not tested this one.</p>
    {u.databaseChanges.length ? <><p><strong>{count(u.databaseChanges.length, 'database change')} cannot be undone.</strong> There are no scripts that reverse them. The older version would have to run on the newer database, or a backup from before the release has to be restored, which loses everything saved since. The platform makes no backups.</p><ul>{u.databaseChanges.map(m => <li key={m} className="mono">{m}</li>)}</ul></>
      : <p>This database has no changes that the older version did not have, so none have to be undone.</p>}
    {!!u.appliedSinceProposed.length && <p>Applied after this release was proposed: {u.appliedSinceProposed.join(', ')}.</p>}
    {u.unknownActions === null ? <p><strong>Not checked:</strong> whether the older version would understand the active policy. The policy or the older contract could not be read.</p>
      : !!u.unknownActions.length && u.ignoresUnknownActions ? <><p>The older version would ignore these actions, which it does not know. Everything else in the active policy would still apply. A policy drafted while the older version runs leaves them out, and starting this version again does not bring them back. An admin would have to draft a policy that lists them again; the policy page offers one.</p><ul>{u.unknownActions.map(a => <li key={a} className="mono">{a}</li>)}</ul></>
      : !!u.unknownActions.length && <><p><strong>The older version would refuse almost everything{u.restorablePolicy === null ? '' : ' at first'}.</strong> The active policy names actions it does not know, listed below. {u.restorablePolicy === null ? 'There is no earlier policy it could use, so people could not work until someone repairs the policy in the database.' : `A reviewer would have to restore policy version ${u.restorablePolicy} before people could work.`}</p>{u.restorablePolicy !== null && <p><strong>Starting this version again later does not bring these actions back.</strong> The restored policy does not name them, so nobody could use them. An admin would have to draft a policy that lists them, and a reviewer activate it.</p>}<ul>{u.unknownActions.map(a => <li key={a} className="mono">{a}</li>)}</ul></>}
    {u.callersBroken === null && <p><strong>Not known: what going back would break for callers.</strong> Comparing the two contracts reached a limit before it was finished.</p>}
    {!!(u.callersBroken || u.callersNotChecked) && <p>Going back would also change the API. {count(u.callersBroken ?? 0, 'difference')} would break callers who already use this release, and {u.callersNotChecked} could not be checked.</p>}</>;
}

function Report({ id, busy, act }: { id: string; busy: boolean; act: Act }) {
  const [kind, setKind] = useState('tests');
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); const form = e.currentTarget, f = new FormData(form), n = (k: string) => Number(f.get(k)), tests = kind === 'tests';
    const counts = tests ? { passed: n('passed'), failed: n('failed'), skipped: n('skipped') } : null;
    if (await act(async () => { await api('POST', `${BASE}/releases/${id}/evidence`, { kind, outcome: counts ? counts.failed === 0 && counts.passed > 0 ? 'passed' : 'failed' : f.get('outcome'), counts, command: f.get('command'), note: String(f.get('note')).trim() || null }); return 'The result is recorded as reported by you.'; })) form.reset();
  };
  return <details><summary>Report a result</summary><form className="propose" onSubmit={submit}><p>Report only what you ran on this exact commit. It is shown with your name, and you cannot approve this release afterwards. Do not paste passwords or keys.</p>
    <label>Check<select value={kind} onChange={e => setKind(e.target.value)}>{(['tests', 'typecheck', 'build', 'other'] as const).map(k => <option key={k} value={k}>{KINDS[k]}</option>)}</select></label>
    {kind === 'tests' ? <div className="eng-pair">{['passed', 'failed', 'skipped'].map(k => <label key={k}>{k[0]!.toUpperCase() + k.slice(1)}<input name={k} type="number" min="0" max="1000000" required /></label>)}</div>
      : <label>Result<select name="outcome" required defaultValue=""><option value="" disabled>Choose</option><option value="passed">Passed</option><option value="failed">Failed</option></select></label>}
    <label>Command you ran<input name="command" required maxLength={200} autoComplete="off" /></label><label>Note, if needed<input name="note" maxLength={500} /></label>
    <button className="primary" disabled={busy}>Report result</button></form></details>;
}
