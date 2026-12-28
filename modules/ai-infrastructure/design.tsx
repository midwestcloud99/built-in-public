// AI Infrastructure from the platform: the month's budget and what is used of it, the approved models with their prices, and every request as it was recorded.
// No provider key is connected, so the simulated provider answers for every model and its usage is small; the records say "simulated". Auto is a rule in code: the size of the text chooses the tier, the label rules models out, and the price decides.
import { useState, type FormEvent } from 'react';
import { api, type RequestError } from '../../apps/web/src/api.ts';
import type { ModulePageProps } from '../../apps/web/src/modules.ts';
import { actAs, Card, num as n, Problem, REASONS, useLoad } from '../../apps/web/src/ui.tsx';
import type { InitiativeT, Page } from '../../packages/contracts/index.ts';
import { NAMED, SAMPLE_NAMES, SAMPLES, TEST_TASK, TIERS } from './catalog.ts';
import type { BudgetT, CallT, ModelT } from './contract.ts';
import './design.css';

type Tier = 'Fast' | 'Balanced' | 'Deep';
const VENDORS: Record<string, string> = { Anthropic: '#c2410c', OpenAI: '#0f766e', 'Z.ai': '#1d4ed8', DeepSeek: '#6d28d9', Simulated: '#64748b' };
const card = (m: Pick<ModelT, 'name'>) => (NAMED as Record<string, { vendor: string; label: string; tier: Tier }>)[m.name] ?? { vendor: 'Simulated', label: m.name, tier: 'Fast' as Tier };
/** Dollars from micros. Small sums keep their cents and fractions, so that a real fraction of a cent is not shown as nothing. */
const usd = (micros: number) => { const x = micros / 1e6; if (x > 0 && x < 0.01) return `${(x * 100).toFixed(x < 0.0001 ? 4 : 2)}¢`; return '$' + x.toLocaleString('en-US', x === 0 || x >= 100 ? { maximumFractionDigits: 0 } : x >= 1 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { minimumFractionDigits: 2, maximumFractionDigits: 4 }); };
const price = (micros: number) => { const x = micros / 1e6; return '$' + (x % 1 ? x.toFixed(2) : String(x)); }, cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
const Dot = ({ p }: { p: string }) => <i className="ai-dot" style={{ background: VENDORS[p] }} aria-hidden="true" />;

function Overview({ can, session }: Pick<ModulePageProps, 'can' | 'session'>) {
  const budget = useLoad<BudgetT>('/modules/ai-infrastructure/budget'), models = useLoad<{ items: ModelT[] }>('/modules/ai-infrastructure/models'), calls = useLoad<Page<CallT>>('/modules/ai-infrastructure/calls', d => d.items.some(c => c.status === 'reserved'));
  const [editing, setEditing] = useState(false), [busy, setBusy] = useState(false), [sample, setSample] = useState<string>('printer'), initiatives = useLoad<Page<InitiativeT>>('/initiatives'), [error, setError] = useState<RequestError>();
  const approved = (models.data?.items ?? []).filter(m => m.status === 'approved' && m.name in NAMED).sort((a, b) => Object.keys(NAMED).indexOf(a.name) - Object.keys(NAMED).indexOf(b.name)), all = calls.data?.items ?? [], b = budget.data, scripted = (models.data?.items ?? []).filter(m => m.status === 'approved' && !(m.name in NAMED));
  // A request names its model as the catalog does, so the model of a call is the approved one whose name it carries.
  const of = (c: CallT) => approved.find(m => c.model === `${m.provider} ${m.name} ${m.version}`), cost = (c: CallT) => c.actualMicros ?? (c.status === 'reserved' || c.status === 'unknown' ? c.estimatedMicros : 0);
  const by = (m: ModelT) => all.filter(c => of(c)?.id === m.id), spentOn = (m: ModelT) => by(m).reduce((s, c) => s + cost(c), 0);
  const use = b?.use, spent = use ? use.reserved + use.unknown + use.simulated + use.reported : 0, limit = b?.budget?.monthlyMicros ?? 0, answered = all.filter(c => c.status === 'answered'), refused = all.filter(c => c.status === 'refused').length;
  const fast = answered.filter(c => { const m = of(c); return m && card(m).tier === 'Fast'; }).length, vendors = [...new Set(approved.map(m => card(m).vendor))], perVendor = vendors.map(v => [v, approved.filter(m => card(m).vendor === v).reduce((s, m) => s + spentOn(m), 0)] as const), shown = perVendor.reduce((s, [, c]) => s + c, 0);
  const month = b ? new Date(`${b.month.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : '';
  const save = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const f = new FormData(e.currentTarget); setBusy(true); setError(undefined);
    void api('POST', '/modules/ai-infrastructure/budget', { monthlyMicros: Math.round(Number(f.get('dollars')) * 1e6), requestsPerMinute: Number(f.get('rate')), expectedVersion: b?.budget?.version ?? 0 }).then(() => setEditing(false), setError).finally(() => { setBusy(false); budget.reload(); }); };
  const routed = all.filter(c => c.route && c.attempt === 1), tierOf = (c: CallT) => TIERS.find(x => c.route!.startsWith(x));
  // Only an operator may start a request. So it is sent as the company's operator, and the page goes back to the person it was.
  const tryIt = () => { const work = initiatives.data?.items.find(i => i.status === 'approved'); if (!work) return; setBusy(true); setError(undefined);
    void actAs(session, 'operator', () => api('POST', '/runs', { initiativeId: work.id, task: TEST_TASK, input: { modelId: 'auto', sample } }), 'send it').catch(setError).finally(() => { setBusy(false); setTimeout(() => { calls.reload(); budget.reload(); }, 1200); }); };
  return <><Problem error={error ?? budget.error ?? models.error ?? calls.error} />
    <Card title="Key numbers"><div className="key-numbers">
      <div><span>Budget this month</span><strong>{b?.budget ? usd(limit) : 'None'}</strong><small>{b?.budget ? month : 'Every request is refused without one'}</small></div>
      <div><span>Spent so far</span><strong>{usd(spent)}</strong><small>{limit ? spent / limit < 0.0001 ? (spent ? 'Under 0.01% of the budget' : 'Nothing used yet') : `${(spent / limit * 100).toFixed(spent / limit < 0.01 ? 2 : 1)}% of the budget` : 'No budget set'}</small></div>
      <div><span>Requests</span><strong>{n(all.length)}{calls.data?.nextCursor ? '+' : ''}</strong><small>{refused} refused before any provider saw them</small></div>
      <div><span>Answered by a fast model</span><strong>{answered.length ? `${Math.round(fast / answered.length * 100)}%` : '—'}</strong><small>{answered.length} answered</small></div>
      <div><span>Models approved</span><strong>{approved.length}</strong><small>From {vendors.length} {vendors.length === 1 ? 'provider' : 'providers'}, each by a second person</small></div></div></Card>
    <Card title={`Budget for ${month}`} aside={<><span className="hint">{b?.budget ? `${b.budget.requestsPerMinute} requests a minute · set by ${b.budget.setBy}` : ''}</span>{can('budget.set') && <button onClick={() => setEditing(!editing)}>{editing ? 'Close' : 'Change budget'}</button>}</>}>
      {editing && <form className="panel ai-form" onSubmit={save}><label>Dollars a month<input name="dollars" type="number" min={0} step="1" required defaultValue={limit / 1e6} /></label><label>Requests a minute<input name="rate" type="number" min={1} max={1000} required defaultValue={b?.budget?.requestsPerMinute ?? 60} /></label><button className="primary" disabled={busy}>Save budget</button></form>}
      <div className="ai-bar" role="img" aria-label={`${usd(spent)} of ${usd(limit)} spent`}>{limit > 0 && perVendor.map(([v, c]) => <i key={v} style={{ width: `${Math.max(c / limit * 100, c ? 0.4 : 0)}%`, background: VENDORS[v] }} title={`${v}: ${usd(c)}`} />)}</div>
      <div className="ai-legend">{perVendor.map(([v, c]) => <div key={v}><Dot p={v} /><span>{v}</span><strong>{usd(c)}</strong><small>{shown ? `${Math.round(c / shown * 100)}% of spend` : 'No spend yet'}</small></div>)}<div><i className="ai-dot left" aria-hidden="true" /><span>Left</span><strong>{b?.leftMicros === null || b?.leftMicros === undefined ? '—' : usd(b.leftMicros)}</strong><small>Requests are refused at {usd(limit)}</small></div></div>
      {use && <dl className="ai-use"><div><dt>Reserved for open requests</dt><dd>{usd(use.reserved)}</dd></div><div><dt>Outcome unknown, counted in full</dt><dd>{usd(use.unknown)}</dd></div><div><dt>Settled, simulated provider</dt><dd>{usd(use.simulated)}</dd></div><div><dt>Settled, reported by a provider</dt><dd>{usd(use.reported)}</dd></div></dl>}</Card>
    <Card title="Models" aside={<span className="hint">Price for a million tokens, in and out</span>}>
      {approved.length ? <><div className="ai-models">{approved.map(m => { const c = card(m); return <div className="ai-model" key={m.id} style={{ borderTopColor: VENDORS[c.vendor] }}><p className="ai-prov"><Dot p={c.vendor} />{c.vendor}<span className={`ai-tier ${c.tier.toLowerCase()}`}>{c.tier}</span></p>
        <h3>{c.label}</h3><p className="mono">{m.name}</p>
        <dl><div><dt>In</dt><dd>{price(m.inputPrice)}</dd></div><div><dt>Out</dt><dd>{price(m.outputPrice)}</dd></div><div><dt>Requests</dt><dd>{n(by(m).length)}</dd></div><div><dt>Spend</dt><dd>{usd(spentOn(m))}</dd></div></dl>
        <p className="ai-data">Up to {m.maxClassification} · approved by {m.approvedBy}</p></div>; })}</div>{scripted.length > 0 && <p className="hint ai-also">Also approved, with scripted answers for the agents: {scripted.map(m => <code key={m.id}>{m.provider} {m.name}</code>)}</p>}</> : <p className="empty">No model is approved yet.</p>}</Card>
    <Card title="Auto: the cheapest model that answers well" aside={<><span className="hint">{routed.length} requests chose their model this way</span><select aria-label="Text to send" value={sample} onChange={e => setSample(e.target.value)}>{SAMPLE_NAMES.map(x => <option key={x} value={x}>{SAMPLES[x].label}</option>)}</select><button className="primary" disabled={busy} onClick={tryIt}>Send, as the operator</button></>}>
      <div className="ai-route"><div className="ai-step"><b>1 · Check</b><span>Approved model, data label, inspection, rate and budget</span></div><i>›</i>
        <div className="ai-step"><b>2 · Size the question</b><span>Up to 600 bytes is short, up to 3,000 medium, more is long</span></div><i>›</i>
        <div className="ai-tiers">{(['Fast', 'Balanced', 'Deep'] as Tier[]).map(t => { const ms = approved.filter(m => card(m).tier === t), share = routed.length ? routed.filter(c => tierOf(c) === t).length / routed.length : 0; return <div key={t} className={`ai-lane ${t.toLowerCase()}`}><b>{t}<em>{Math.round(share * 100)}%</em></b><span>{ms.map(m => card(m).label).join(' · ') || 'None approved'}</span></div>; })}</div><i>›</i>
        <div className="ai-step"><b>3 · Check the answer</b><span>No answer from the model: send it one tier up, once</span></div></div></Card>
    <Card title="Recent requests" aside={<span className="hint">One line for each attempt, refused ones too</span>}>{all.length ? <div className="ai-table"><table><thead><tr><th>Time</th><th>Started by</th><th>Model</th><th>Data label</th><th className="num">Tokens</th><th className="num">Cost</th><th className="num">Time taken</th><th>Outcome</th><th>Why</th></tr></thead>
      <tbody>{all.slice(0, 12).map(c => { const m = of(c), tokens = (c.inputTokens ?? 0) + (c.outputTokens ?? 0), out = c.status === 'answered' ? 'answered' : c.status === 'refused' || c.status === 'declined' ? 'refused' : 'escalated'; return <tr key={c.id}><td>{clock(c.createdAt)}</td><td>{c.startedBy}</td><td><strong>{m ? card(m).label : c.model ?? '—'}</strong>{c.fallbackFor && <small> · fallback</small>}</td><td>{c.classification ? cap(c.classification) : '—'}</td><td className="num">{tokens ? n(tokens) : '—'}</td><td className="num">{c.actualMicros === null ? '—' : usd(c.actualMicros)}</td><td className="num">{c.milliseconds === null ? '—' : c.milliseconds < 1000 ? `${c.milliseconds} ms` : `${(c.milliseconds / 1000).toFixed(1)} s`}</td><td><span className={`ai-out ${out}`}>{cap(c.status)}</span></td><td>{c.reason ? REASONS[c.reason] ?? c.reason : c.route ?? ''}</td></tr>; })}</tbody></table></div> : <p className="empty">No request yet.</p>}</Card>
    <Card title="Every request, in this order"><ol className="ai-checks"><li><b>Who is asking</b>Signed in, with a role the policy lets make this request</li><li><b>Which model</b>Approved by someone other than its proposer</li><li><b>What data</b>The label of the text is within the model's limit</li><li><b>What it says</b>No decoy, secret or hidden instruction in the text</li><li><b>How fast</b>Under the organization's requests a minute</li><li><b>How much</b>The estimated cost is reserved from the budget first</li><li><b>Record</b>Every attempt is kept, also the refused ones</li></ol></Card></>;
}

export function Infrastructure() {
  return <div className="ai-infra"><div className="ai-infra-row">
      <div className="ai-box"><h3>Callers</h3>{['Agent Platform: sorting work', 'Agent Platform: answers from the library', 'Model test requests'].map(c => <span key={c}>{c}</span>)}</div><i>›</i>
      <div className="ai-box gate"><h3>Model gateway</h3><b>One door to every model</b><div>{['Role (RBAC)', 'Policy', 'Approved model', 'Data label', 'Inspection', 'Rate', 'Budget', 'Auto router', 'Record'].map(c => <em key={c}>{c}</em>)}</div></div><i>›</i>
      <div className="ai-box"><h3>Simulated provider</h3><span>Scripted answers for the models of four vendors. No key is connected.</span>{Object.keys(VENDORS).slice(0, 4).map(p => <span key={p}><Dot p={p} />{p}<small>{Object.values(NAMED).filter(m => m.vendor === p).length} models</small></span>)}</div></div>
    <div className="ai-infra-row under"><div className="ai-box rbac"><h3>Roles and permissions (RBAC)</h3><span>A role decides who may propose, test and approve a model, and who sets the budget</span><div className="ai-roles">{[['Operator', 'Propose, test, call'], ['Reviewer', 'Approve, withdraw'], ['Admin', 'Withdraw'], ['Sponsor', 'Set the budget'], ['Auditor', 'Read records']].map(([r, may]) => <em key={r}><b>{r}</b>{may}</em>)}</div></div><div className="ai-box"><h3>PostgreSQL</h3><span>Requests, budgets, approvals and the audit log, one organization per row</span></div><div className="ai-box"><h3>Worker</h3><span>Retries, timeouts and settling the recorded cost after each answer</span></div><div className="ai-box"><h3>Secrets</h3><span>No provider key exists. One would be read on the server, in the one function that sends</span></div><div className="ai-box"><h3>Kill switch</h3><span>Governance can stop every model call at once</span></div></div></div>;
}

export function AiDesignPage({ can, session }: ModulePageProps) {
  return <div className="ai-design"><div className="page-head"><div><h1>AI Infrastructure</h1></div></div><Overview can={can} session={session} /></div>;
}
