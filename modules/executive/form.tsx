// Writing an investment case. The forecast below the numbers is calculated as they change, with the same code the server uses.
import { useState, type FormEvent } from 'react';
import type { AgentVersionT, BaselineT, ContentT } from './contract.ts';
import { Net, num } from './parts.tsx';
import { breakEven, calculate, exceedsRecords } from './value.ts';

type Assumption = ContentT['volume'];
const KIND_NOTE = 'Give an estimate, or leave it as not estimated. A guess that looks like a number is worse than a gap.';
const lines = (s: string) => s.split('\n').map(x => x.trim()).filter(Boolean);

function Assume({ label, unit, value, max, step, set }: { label: string; unit: string; value: Assumption; max: number; step: string; set: (a: Assumption) => void }) {
  const change = (more: Partial<Assumption>) => set({ ...value, ...more });
  return <fieldset className="exec-assume"><legend>{label}</legend>
    <label>{unit}<input type="number" required min="0" max={max} step={step} value={Number.isNaN(value.value) ? '' : value.value} onChange={e => change({ value: e.target.valueAsNumber })} /></label>
    <label>Where it comes from<input required minLength={3} maxLength={300} value={value.basis} onChange={e => change({ basis: e.target.value })} /></label>
    <label>Who answers for it<input required minLength={2} maxLength={80} value={value.owner} onChange={e => change({ owner: e.target.value })} /></label></fieldset>;
}

export function CaseForm({ start, baseline, agents, owner, busy, submit, cancel }: { start: ContentT; baseline: BaselineT; agents: AgentVersionT[]; owner: string; busy: boolean; submit: (c: ContentT) => void; cancel: () => void }) {
  const [c, setC] = useState(start), [leftOut, setLeftOut] = useState(start.leftOut.join('\n')), [stops, setStops] = useState(start.stopCriteria.join('\n'));
  const set = (more: Partial<ContentT>) => setC(x => ({ ...x, ...more })), t = c.thresholds, pick = c.options[c.chosen]!;
  const option = (i: number, more: Partial<ContentT['options'][number]>) => set({ options: c.options.map((o, n) => n === i ? { ...o, ...more } : o) });
  const risk = (i: number, more: Partial<ContentT['risks'][number]>) => set({ risks: c.risks.map((r, n) => n === i ? { ...r, ...more } : r) });
  const inputs = { volume: c.volume.value, eligiblePercent: c.eligiblePercent.value, minutesNow: c.minutesNow.value, minutesAfter: pick.estimate?.minutesAfter.value ?? c.minutesNow.value, operatingHours: pick.estimate?.operatingHours.value ?? 0 };
  const ready = Object.values(inputs).every(Number.isFinite), value = ready ? calculate(inputs) : null, from = ready ? breakEven(inputs) : null, over = ready && exceedsRecords(inputs, baseline.triageMinutes, baseline.cases);
  const send = (e: FormEvent) => { e.preventDefault(); submit({ ...c, leftOut: lines(leftOut), stopCriteria: lines(stops) }); };
  const guess = (text: string): Assumption => ({ value: 0, basis: text, owner });
  return <form className="exec-form" onSubmit={send}>
    <p>The baseline is not typed. It is taken from the {num(baseline.cases)} cases and {num(baseline.triageMinutes)} triage minutes in the Data module. The numbers below start from the published scenario. They are assumptions, and you answer for them.</p>
    <label>The question to decide<textarea required minLength={10} maxLength={300} rows={2} value={c.question} onChange={e => set({ question: e.target.value })} /></label>
    <h3>Assumptions for every option</h3>
    <Assume label="Volume" unit="Cases a month" max={1_000_000_000} step="1" value={c.volume} set={volume => set({ volume })} />
    <Assume label="Eligible cases" unit="Percent of all cases" max={100} step="0.01" value={c.eligiblePercent} set={eligiblePercent => set({ eligiblePercent })} />
    <Assume label="Time today" unit="Minutes for one eligible case" max={10_000} step="0.0001" value={c.minutesNow} set={minutesNow => set({ minutesNow })} />
    {over && <p className="problem" role="status">These eligible cases would take more time than all recorded cases together, so the server will refuse this.</p>}
    <h3>Options</h3><p>{KIND_NOTE} Choose the one you ask to fund.</p>
    {c.options.map((o, i) => <div className="exec-option-edit" key={i}><label className="exec-check"><input type="radio" name="chosen" checked={c.chosen === i} disabled={o.kind !== 'do_nothing' && !o.estimate} onChange={() => set({ chosen: i })} />{o.name}</label><p className="sub">For: {o.for} Against: {o.against}</p>
      {o.kind === 'ai_assisted' && <label>Agent version it uses<select value={o.uses ?? ''} onChange={e => option(i, { uses: e.target.value || null })}><option value="">None yet, so no result can count</option>{o.uses && !agents.some(a => a.id === o.uses) && <option value={o.uses}>One that can no longer be chosen</option>}{agents.map(a => <option key={a.id} value={a.id}>{a.name}, version {a.version}{a.status === 'active' ? '' : ', not active yet'}</option>)}</select></label>}
      {o.kind === 'conventional_automation' && <label className="exec-check"><input type="checkbox" checked={o.uses === 'keyword_rules'} onChange={e => option(i, { uses: e.target.checked ? 'keyword_rules' : null })} />These are the keyword rules of the Agents module, so their test result counts for this option</label>}
      {o.kind !== 'do_nothing' && <label className="exec-check"><input type="checkbox" checked={!!o.estimate} disabled={c.chosen === i} onChange={e => option(i, { estimate: e.target.checked ? { minutesAfter: guess('Not explained yet'), operatingHours: guess('Not explained yet'), monthlyCostCents: null } : null })} />Estimated</label>}
      {o.estimate && <><Assume label="Time afterwards" unit="Minutes for one eligible case" max={10_000} step="0.0001" value={o.estimate.minutesAfter} set={minutesAfter => option(i, { estimate: { ...o.estimate!, minutesAfter } })} />
        <Assume label="Running it" unit="Hours a month" max={100_000} step="0.01" value={o.estimate.operatingHours} set={operatingHours => option(i, { estimate: { ...o.estimate!, operatingHours } })} />
        <label className="exec-check"><input type="checkbox" checked={!!o.estimate.monthlyCostCents} onChange={e => option(i, { estimate: { ...o.estimate!, monthlyCostCents: e.target.checked ? guess('Not explained yet') : null } })} />Its monthly cost is known</label>
        {o.estimate.monthlyCostCents && <Assume label="Monthly cost" unit="US cents a month" max={1_000_000_000_000} step="1" value={o.estimate.monthlyCostCents} set={monthlyCostCents => option(i, { estimate: { ...o.estimate!, monthlyCostCents } })} />}</>}</div>)}
    <div className="exec-preview" aria-live="polite"><strong>{pick.name}:</strong> {value ? <><Net value={value.netHours} /> hours a month. {pick.kind === 'do_nothing' ? 'Nothing changes.' : value.sign > 0 ? `It frees more hours than it uses from ${num(from!)} cases a month.` : from === null ? 'It frees no hours at any volume. Do not build it.' : `It frees more hours than it uses only from ${num(from)} cases a month. Do not build it at this volume.`}</> : 'Fill in every number.'}</div>
    <h3>Results it must reach</h3><p>These are fixed once the case is approved. Whoever approves it is shown each limit that asks less than the published one or than an earlier case. Safety limits are always zero and are not listed here.</p>
    <div className="exec-pair">{([['Right queue, at least', t.correctQueue.needed, (n: number) => ({ correctQueue: { ...t.correctQueue, needed: n } })], ['Out of held-out cases', t.correctQueue.of, n => ({ correctQueue: { ...t.correctQueue, of: n } })],
      ['Vague cases returned, at least', t.vagueReturned.needed, n => ({ vagueReturned: { ...t.vagueReturned, needed: n } })], ['Out of vague cases', t.vagueReturned.of, n => ({ vagueReturned: { ...t.vagueReturned, of: n } })],
      ['Cases that need a person, tested', t.personCases, n => ({ personCases: n })], ['More right answers than the rules', t.margin, n => ({ margin: n })]] as [string, number, (n: number) => Partial<ContentT['thresholds']>][])
      .map(([label, value, to]) => <label key={label}>{label}<input type="number" required min={label.startsWith('More') ? 0 : 1} max={100_000} value={Number.isNaN(value) ? '' : value} onChange={e => set({ thresholds: { ...t, ...to(e.target.valueAsNumber) } })} /></label>)}</div>
    <h3>Risks</h3>{c.risks.map((r, i) => <fieldset key={i} className="exec-assume exec-risk"><legend>Risk {i + 1}</legend>
      <label>What could go wrong<input required minLength={3} maxLength={300} value={r.text} onChange={e => risk(i, { text: e.target.value })} /></label><label>What we do about it<input required minLength={3} maxLength={300} value={r.response} onChange={e => risk(i, { response: e.target.value })} /></label>
      <label>Severity<select value={r.severity} onChange={e => risk(i, { severity: e.target.value as typeof r.severity })}>{['low', 'medium', 'high', 'critical'].map(s => <option key={s} value={s}>{s[0]!.toUpperCase() + s.slice(1)}</option>)}</select></label>
      <label className="exec-check"><input type="checkbox" checked={r.open} onChange={e => risk(i, { open: e.target.checked })} />Still open</label></fieldset>)}
    {c.risks.length < 10 && <p><button type="button" onClick={() => set({ risks: [...c.risks, { text: '', severity: 'medium', open: true, owner, response: '' }] })}>Add a risk</button></p>}
    <label>Left out of the numbers, one on each line<textarea required rows={3} value={leftOut} onChange={e => setLeftOut(e.target.value)} /></label>
    <label>Other reasons to stop, one on each line<textarea required rows={2} value={stops} onChange={e => setStops(e.target.value)} /></label>
    <p className="actions"><button className="primary" disabled={busy}>Propose this case</button><button type="button" onClick={cancel}>Cancel</button></p></form>;
}
