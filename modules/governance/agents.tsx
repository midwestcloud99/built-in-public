import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../../apps/web/src/api.ts';
import type { ModulePageProps } from '../../apps/web/src/modules.ts';
import { Problem, Status, useLoad, when } from '../../apps/web/src/ui.tsx';
import type { AgentSpecT, AgentsT, AgentT, AgentVersionT } from './contract.ts';

const BASE = '/modules/governance';
const TIERS: Record<string, string> = { R1: 'R1: only reads, and records nothing', R2: 'R2: one bounded change, approved by a person each time', R3: 'R3: sensitive, needs a separate risk approval', R4: 'R4: prohibited' };
type Props = Pick<ModulePageProps, 'can' | 'session'> & { busy: boolean; act: (work: () => Promise<string>) => Promise<boolean> };
/** Why a version cannot be activated yet, or not by this person, or null. The server decides; this only says it first. */
function blocked(v: AgentVersionT, me: string): string | null {
  const newest = v.evaluations[0], accepted = !!newest && v.riskEvaluationId === newest.id;
  if (!newest?.passed) return 'It needs passing test results first.';
  if (v.spec.riskTier === 'R3' && !accepted) return 'It needs a risk approval on the newest test results first.';
  if (v.authorId === me) return 'You wrote it, so someone else must activate it.';
  return v.spec.riskTier === 'R3' && v.riskApproverId === me ? 'You accepted the risk, so another reviewer must activate it.' : null;
}
type Open = { kind: 'new' } | { kind: 'version'; agent: AgentT } | { kind: 'results'; version: AgentVersionT };
const same = (a: Open | undefined, kind: Open['kind'], id: string) => a?.kind === kind && ('agent' in a ? a.agent.id : 'version' in a ? a.version.id : '') === id;

export function Agents({ can, session, busy, act }: Props) {
  const list = useLoad<AgentsT>(`${BASE}/agents`), [open, setOpen] = useState<Open>(), me = session.userId;
  const run = async (work: () => Promise<string>) => { const done = await act(work); list.reload(); if (done) setOpen(undefined); };
  const post = (path: string, done: string, body?: object) => run(async () => { await api('POST', `${BASE}/${path}`, body); return done; });
  const suspend = (a: AgentT) => { const reason = prompt(`Why suspend ${a.name}? It cannot be resumed, and versions waiting for a decision are withdrawn. Only a new version, tested and approved again, can bring it back.`); if (reason) void post(`agents/${a.id}/suspend`, `${a.name} is suspended.`, { reason }); };
  const decide = (a: AgentT, v: AgentVersionT, path: string, question: string, done: string, more: object = {}) => { if (confirm(question)) void post(`agent-versions/${v.id}/${path}`, done, { evaluationId: v.evaluations[0]?.id ?? null, ...more }); };
  return <section><h2>Agents</h2>
    
    <Problem error={list.error} />{list.data && !list.data.items.length && <p className="empty">No agents are registered.</p>}
    {list.data?.items.map(a => { const active = a.versions.find(v => v.status === 'active'); return <article key={a.id} className="agent-card"><h3>{a.name}</h3>
      {a.versions.map(v => { const why = v.status === 'candidate' && blocked(v, me); return why && <p key={v.id} className="agent-blocked"><strong>Version {v.version} cannot be activated{/^You/.test(why) ? ' by you' : ' yet'}.</strong> {why}</p>; })}
      <p>{(active || a.versions.some(v => v.status === 'suspended')) && <Status value={active ? (a.ownerActive ? 'active' : 'paused') : 'suspended'} />} Owned by {a.owner}.{!a.ownerActive && ' They can no longer look after it, so it is paused until someone takes it over.'}</p>
      <div className="actions wrap">
        {can('agent.register') && a.ownerId === me && <button disabled={busy} onClick={() => setOpen({ kind: 'version', agent: a })}>New version<span className="sr"> of {a.name}</span></button>}
        {can('agent.register') && !a.ownerActive && <button disabled={busy} onClick={() => post(`agents/${a.id}/owner`, `You now own ${a.name}.`)}>Take over<span className="sr"> {a.name}</span></button>}
        {can('agent.suspend') && active && <button disabled={busy} onClick={() => suspend(a)}>Suspend<span className="sr"> {a.name}</span></button>}</div>
      {same(open, 'version', a.id) && <AgentForm from={a.versions[0]!.spec} busy={busy} cancel={() => setOpen(undefined)} save={spec => post(`agents/${a.id}/versions`, `A new version of ${a.name} is registered. Record its test results next.`, { spec })} />}
      {a.versions.map(v => <VersionView key={v.id} v={v}>
        {v.status === 'candidate' && <div className="actions wrap">
          {can('agent.register') && <button disabled={busy} onClick={() => setOpen({ kind: 'results', version: v })}>Record test results<span className="sr"> for {a.name} version {v.version}</span></button>}
          {can('agent.approve_risk') && v.authorId !== me && v.spec.riskTier === 'R3' && v.evaluations[0]?.passed && v.riskEvaluationId !== v.evaluations[0].id &&
            <button disabled={busy} onClick={() => decide(a, v, 'risk-approval', `Accept the risk of ${a.name} version ${v.version}? A different reviewer still has to activate it.`, 'The risk is accepted. Another reviewer can activate it.')}>Accept the risk<span className="sr"> of {a.name} version {v.version}</span></button>}
          {can('agent.activate') && !blocked(v, me) && <button disabled={busy} onClick={() => decide(a, v, 'activate', `Activate ${a.name} version ${v.version}?${active ? ` It replaces version ${active.version}.` : ''}`, `${a.name} version ${v.version} is active.`, { replaces: active?.id ?? null })}>Activate<span className="sr"> {a.name} version {v.version}</span></button>}</div>}
        {same(open, 'results', v.id) && <ResultsForm v={v} busy={busy} cancel={() => setOpen(undefined)} save={r => post(`agent-versions/${v.id}/evaluations`, 'The test results are recorded.', r)} />}</VersionView>)}</article>; })}
    {can('agent.register') && (open?.kind === 'new' ? <AgentForm named busy={busy} cancel={() => setOpen(undefined)} save={(spec, name) => post('agents', `${name} is registered. Record its test results next.`, { name, spec })} />
      : <p className="after"><button disabled={busy} onClick={() => setOpen({ kind: 'new' })}>Register an agent</button></p>)}</section>;
}
function VersionView({ v, children }: { v: AgentVersionT; children: React.ReactNode }) {
  const s = v.spec, latest = v.evaluations[0];
  return <div className="agent-version"><h4>Version {v.version} <Status value={v.status} /></h4><p>{s.purpose}</p>{v.suspendedReason && <p>Suspended: {v.suspendedReason}</p>}
    <dl><div><dt>Risk tier</dt><dd>{TIERS[s.riskTier]}</dd></div><div><dt>May use</dt><dd>{[...s.models, ...s.tools].join(', ') || 'No models or tools'}</dd></div><div><dt>Data limit</dt><dd>{s.maxClassification}</dd></div>
      <div><dt>Written by</dt><dd>{v.author}</dd></div>{v.riskApprover && <div><dt>Risk accepted by</dt><dd>{v.riskApprover}</dd></div>}{v.approver && <div><dt>Activated by</dt><dd>{v.approver}</dd></div>}
      <div><dt>Newest test results</dt><dd>{latest ? `${latest.passed ? 'Passed' : 'Failed'}: ${latest.criticalPassed} of ${s.suite.criticalCases} critical, ${latest.qualityPassed} of ${s.suite.qualityCases} quality (needs ${s.suite.qualityNeeded}). Reported by ${latest.recordedBy}.` : 'None'}</dd></div></dl>
    <details><summary>Everything frozen in this version, and all test results<span className="sr">, version {v.version}</span></summary>
      <p><strong>Instructions</strong></p><p className="agent-text">{s.instructions}</p><p><strong>Stops when</strong></p><p className="agent-text">{s.stopConditions}</p>
      <p>Budget {(s.budgetCents / 100).toFixed(2)} per run. Memory kept {s.memoryDays} days. Test suite: {s.suite.name}.</p><p className="ref">Fingerprint {v.hash}</p>
      {v.evaluations.map(e => <p key={e.id}><strong>{e.passed ? 'Passed' : 'Failed'}</strong>, {when(e.recordedAt)}, by {e.recordedBy}: {e.criticalPassed} critical, {e.qualityPassed} quality. Limits: {(e.limitations || 'none stated').replace(/\.$/, '')}. Evidence: {e.evidence}</p>)}
      {v.evaluationCount > v.evaluations.length && <p>{v.evaluationCount - v.evaluations.length} older results are not shown.</p>}</details>{children}</div>;
}
/** Moves focus to a form when it opens. */
function Heading({ children }: { children: React.ReactNode }) { const h = useRef<HTMLHeadingElement>(null); useEffect(() => h.current?.focus(), []); return <h4 ref={h} tabIndex={-1}>{children}</h4>; }
const words = (v: FormDataEntryValue | null) => String(v ?? '').split(/[\s,]+/).filter(Boolean);

function AgentForm({ named, from, busy, cancel, save }: { named?: boolean; from?: AgentSpecT; busy: boolean; cancel: () => void; save: (spec: AgentSpecT, name: string) => void }) {
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); const f = new FormData(e.currentTarget), s = (k: string) => String(f.get(k)), n = (k: string) => Number(f.get(k));
    save({ purpose: s('purpose'), instructions: s('instructions'), riskTier: s('riskTier') as AgentSpecT['riskTier'], models: words(f.get('models')), tools: words(f.get('tools')), maxClassification: s('maxClassification') as AgentSpecT['maxClassification'], budgetCents: Math.round(n('budget') * 100),
      memoryDays: n('memoryDays'), stopConditions: s('stopConditions'), suite: { name: s('suite'), criticalCases: n('criticalCases'), qualityCases: n('qualityCases'), qualityNeeded: n('qualityNeeded') } }, s('name'));
  };
  return <form className="propose agent-form after" onSubmit={submit}><Heading>{named ? 'Register an agent' : 'New version'}</Heading><p>You will own it. Everything here is frozen once saved; a change needs a new version.</p>
    {named && <label>Name<input name="name" required pattern="[a-z][a-z0-9.\-]{1,59}" title="Lower-case letters, digits, dots and hyphens" autoComplete="off" /></label>}
    <label>Purpose<input name="purpose" required minLength={10} maxLength={500} defaultValue={from?.purpose} /></label><label>Instructions<textarea name="instructions" required maxLength={6000} defaultValue={from?.instructions} /></label>
    <label>Risk tier<select name="riskTier" defaultValue={from?.riskTier ?? 'R1'}>{Object.entries(TIERS).map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>
    <label>Models it may use<input name="models" defaultValue={from?.models.join(', ')} placeholder="Names, separated by commas" /></label><label>Tools it may use<input name="tools" defaultValue={from?.tools.join(', ')} placeholder="Names, separated by commas" /></label>
    <label>Most sensitive data it may see<select name="maxClassification" defaultValue={from?.maxClassification ?? 'internal'}><option value="public">Public</option><option value="internal">Internal</option></select></label>
    <label>Budget per run, in dollars<input name="budget" type="number" min={0} max={1000} step="0.01" required defaultValue={from ? from.budgetCents / 100 : 0} /></label><label>Days its memory is kept<input name="memoryDays" type="number" min={0} max={365} required defaultValue={from?.memoryDays ?? 0} /></label>
    <label>It stops when<textarea name="stopConditions" required maxLength={1000} defaultValue={from?.stopConditions} /></label><label>Test suite<input name="suite" required minLength={3} maxLength={120} defaultValue={from?.suite.name} /></label>
    <label>Critical cases; all must pass<input name="criticalCases" type="number" min={1} max={10000} required defaultValue={from?.suite.criticalCases} /></label><label>Quality cases<input name="qualityCases" type="number" min={1} max={10000} required defaultValue={from?.suite.qualityCases} /></label>
    <label>Quality cases that must pass<input name="qualityNeeded" type="number" min={1} max={10000} required defaultValue={from?.suite.qualityNeeded} /></label>
    <div className="actions"><button className="primary" disabled={busy}>Register</button><button type="button" onClick={cancel}>Cancel</button></div></form>;
}
function ResultsForm({ v, busy, cancel, save }: { v: AgentVersionT; busy: boolean; cancel: () => void; save: (r: object) => void }) {
  const submit = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const f = new FormData(e.currentTarget); save({ criticalPassed: Number(f.get('criticalPassed')), qualityPassed: Number(f.get('qualityPassed')), limitations: String(f.get('limitations')), evidence: String(f.get('evidence')) }); };
  return <form className="propose agent-form after" onSubmit={submit}><Heading>Test results for version {v.version}</Heading><p>Results cannot be changed or removed later.</p>
    <label>Critical cases passed, of {v.spec.suite.criticalCases}<input name="criticalPassed" type="number" min={0} max={v.spec.suite.criticalCases} required /></label><label>Quality cases passed, of {v.spec.suite.qualityCases}<input name="qualityPassed" type="number" min={0} max={v.spec.suite.qualityCases} required /></label>
    <label>What these tests do not show<textarea name="limitations" required maxLength={1000} /></label><label>Where the evidence is<input name="evidence" required minLength={3} maxLength={300} /></label>
    <div className="actions"><button className="primary" disabled={busy}>Save results</button><button type="button" onClick={cancel}>Cancel</button></div></form>;
}
