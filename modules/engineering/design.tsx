// Engineering and DevOps: the newest release with the checks that were run on it, what undoing it would take, and the earlier ones. All read from the platform.
// A release deploys nothing, so the pipeline ends before its last step. The picture of where it runs draws this one computer. The hosting table is a plan: it names each layer by what it does, not by a vendor's product, with the allowance of its lowest tier.
import { useState, type ReactNode } from 'react';
import { Metric, Card, Problem, useLoad, when } from '../../apps/web/src/ui.tsx';
import type { ContractT, ReleaseDetailT, ReleaseT } from './contract.ts';
import type { ModulePageProps } from '../../apps/web/src/modules.ts';
import { EngineeringPage } from './page.tsx';
import './design.css';

type Stage = [name: string, says: string, state: 'done' | 'now' | 'next', took: string];
const COSTS: [layer: string, service: string, allowance: string][] = [
  ['Public site and demo', 'Static files at the edge', 'Unlimited requests'], ['Portal and API', 'Edge functions', '100,000 requests a day'], ['Background jobs', 'Message queue', '10,000 operations a day'],
  ['Database', 'Serverless Postgres, pooled', '1 GB, 100 compute-hours a month'], ['Files', 'Object storage', '10 GB'], ['Operator sign-in', 'Access gateway', '50 users'], ['Models', 'AI gateway', 'Billed by the model providers']];
const Box = ({ title, children, kind = '' }: { title: string; children?: ReactNode; kind?: string }) => <div className={`en-box ${kind}`}><b>{title}</b>{children && <span>{children}</span>}</div>;

/** Where it runs today: one computer. The hosting is a plan, and is told apart from what runs. */
export function WhereItRuns() {
  return <><div className="en-arch">
      <div className="en-col"><h3>Who</h3><Box title="A person at this computer">Opens the portal in a browser</Box><Box title="The clock">Looks at the schedules every 15 seconds</Box></div><i>›</i>
      <div className="en-col"><h3>Front door</h3><Box title="Portal">The built pages, served by the API</Box><Box title="API" kind="main">Every route asks the policy; it listens on this computer only</Box></div><i>›</i>
      <div className="en-col"><h3>Work</h3><Box title="Worker">A process of its own for runs; restarted if it stops</Box><Box title="Release checks">Type check, trial build and access-rule tests, run at first start</Box></div><i>›</i>
      <div className="en-col"><h3>State and services</h3><Box title="Embedded PostgreSQL">Records, the job queue, row-level security, full-text search</Box><Box title="Simulated model provider">Scripted answers; only the worker calls it</Box></div></div>
      <ul className="en-notes"><li><b>One computer, one command.</b> The database, the simulated provider, the API and the worker start and stop together.</li><li><b>A release deploys nothing.</b> It is a record of what was checked and who approved it.</li><li><b>The hosting is a plan.</b> Static files at the edge, edge functions, a message queue, object storage, an access gateway and serverless Postgres, each on its lowest tier.</li></ul></>;
}

function Dashboard() {
  const releases = useLoad<{ items: ReleaseT[] }>('/modules/engineering/releases'), contracts = useLoad<{ items: ContractT[] }>('/modules/engineering/contracts');
  const list = releases.data?.items ?? [], newest = list[0], detail = useLoad<ReleaseDetailT>(newest ? `/modules/engineering/releases/${newest.id}` : null), d = detail.data, running = contracts.data?.items.find(c => c.source === 'running');
  const check = (kind: string) => d?.evidence.find(e => e.kind === kind && e.current), checks = (d?.evidence ?? []).filter(e => e.current && e.outcome !== 'recorded'), passed = checks.filter(e => e.outcome === 'passed').length;
  const stage = (name: string, kind: string, ok: string): Stage => { const e = check(kind); return [name, !e ? 'Not reported' : e.outcome === 'failed' ? 'Failed' : e.passed !== null ? `${e.passed} of ${e.passed + (e.failed ?? 0)} passed` : ok, e?.outcome === 'passed' ? 'done' : e ? 'now' : 'next', e?.reportedBy ? `Reported by ${e.reportedBy}` : '']; };
  const stages: Stage[] = d ? [['Commit', d.commit.slice(0, 7), 'done', `Proposed by ${d.author}`], stage('Type check', 'typecheck', 'No errors'), stage('Build', 'build', 'Portal built'), stage('Tests', 'tests', 'Passed'),
    ['Contract check', d.comparison ? `${d.comparison.breaking} changes break callers` : 'First release, nothing to compare', d.comparison?.breaking ? 'now' : 'done', d.comparison ? `${d.comparison.compatible} compatible` : `Contract ${d.contractVersion}`],
    ['Approval', d.status === 'approved' ? `Approved by ${d.decidedBy}` : d.status === 'turned_down' ? `Turned down by ${d.decidedBy}` : `Waiting for someone other than ${d.author}`, d.status === 'approved' ? 'done' : 'now', d.decidedAt ? when(d.decidedAt) : ''],
    ['Deploy', 'Nothing is deployed from here', 'next', '']] : [];
  return <><Problem error={releases.error ?? contracts.error ?? detail.error} />
    <div className="key-numbers en-keys"><Metric label="Releases recorded" value={<>{list.length}</>} detail={<>{list.filter(r => r.status === 'approved').length} approved, {list.filter(r => r.status === 'proposed').length} waiting</>} target="Recent releases" /><Metric label="Checks on the newest" value={<>{d ? `${passed} of ${checks.length}` : '—'}</>} detail={<>Each run on its commit</>} tab="Release checks" /><Metric label="Changes that break callers" value={<>{d?.comparison ? d.comparison.breaking : 0}</>} detail={<>{d?.comparison ? `${d.comparison.routes?.length ?? 0} routes compared` : 'Compared at every release'}</>} target="If it had to be undone" /><Metric label="Contract running" value={<>{running?.version ?? '—'}</>} detail={<>{running?.hash.slice(0, 12)}</>} tab="Release checks" /><Metric label="Database changes since" value={<>{d ? d.rollback.appliedSinceProposed.length : '—'}</>} detail={<>Applied after the newest release</>} target="If it had to be undone" /></div>
    {d ? <Card title={`Release ${d.commit.slice(0, 7)}: ${d.summary}`} aside={<span className="hint">Opened {when(d.createdAt)} by {d.author}</span>}><ol className="en-pipe">{stages.map(([name, says, state, took]) => <li key={name} className={state}><i aria-hidden="true">{state === 'done' ? '✓' : ''}</i><b>{name}</b><span>{says}</span>{took && <small>{took}</small>}</li>)}</ol></Card> : <Card title="Release"><p className="empty">No release has been proposed.</p></Card>}
    <div className="en-two"><Card title="If it had to be undone">{d ? <ul className="en-envs en-undo">
        <li><div><b>Goes back to</b><span>{d.rollback.target ? `Release ${d.rollback.target.commit.slice(0, 7)}, contract ${d.rollback.target.contractVersion}` : 'Nothing: this is the first approved release'}</span></div></li>
        <li><div><b>Database changes that stay</b><span>{d.rollback.databaseChanges.length ? `${d.rollback.databaseChanges.length} applied here and not for the earlier release` : 'None'}</span></div></li>
        <li><div><b>Callers that would break</b><span>{d.rollback.callersBroken === null ? 'Not known without an earlier release' : d.rollback.callersBroken}</span></div></li>
        <li><div><b>Policy</b><span>{d.rollback.unknownActions?.length ? `${d.rollback.unknownActions.length} actions the earlier code does not know` : 'The earlier code understands the active policy'}</span></div></li></ul> : <p className="empty">Nothing to undo.</p>}</Card>
      <Card title="Recent releases">{list.length ? <ul className="en-envs">{list.slice(0, 6).map(r => <li key={r.id}><div><b className="mono">{r.commit.slice(0, 7)}</b><span>{r.summary}</span></div><div><span className={r.status === 'approved' ? 'en-ok' : r.status === 'turned_down' ? 'en-back' : 'en-wait'}>{r.status === 'approved' ? 'Approved' : r.status === 'turned_down' ? 'Turned down' : 'Waiting for approval'}</span><small>{when(r.createdAt)} · {r.author}</small></div></li>)}</ul> : <p className="empty">None yet.</p>}</Card></div>
    <Card title="Hosting plan: one layer for each job" aside={<span className="hint">The lowest-cost tier of each kind of service</span>}><div className="en-table"><table><thead><tr><th>Layer</th><th>Kind of service</th><th>Allowance before any cost</th></tr></thead>
      <tbody>{COSTS.map(([layer, service, allowance]) => <tr key={layer}><th scope="row">{layer}</th><td>{service}</td><td>{allowance}</td></tr>)}</tbody></table></div></Card></>;
}

export function EngineeringDesignPage(props: ModulePageProps) {
  const [tab, setTab] = useState<'dashboard' | 'checks'>('dashboard');
  return <div className="en-design"><div className="page-head"><div><h1>Engineering and DevOps</h1></div></div>
    <div className="module-tabs" role="group" aria-label="Part of Engineering and DevOps"><button aria-pressed={tab === 'dashboard'} onClick={() => setTab('dashboard')}>Dashboard</button><button aria-pressed={tab === 'checks'} onClick={() => setTab('checks')}>Release checks</button></div>
    <div className="module-tab-panel">{tab === 'dashboard' ? <Dashboard /> : <div className="en-live"><EngineeringPage {...props} /></div>}</div></div>;
}
