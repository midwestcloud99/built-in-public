// The Data Platform as it is: what the platform holds, read from its own routes. Work arrives as an export file; parties arrive as files from the systems that hold them,
// land as received (bronze), are cleaned (silver) and matched into one record each (gold). Nothing on this page is typed in except the words that explain it.
import { useState, type ReactNode } from 'react';
import { api, RequestError } from '../../apps/web/src/api.ts';
import type { ModulePageProps } from '../../apps/web/src/modules.ts';
import { useProfile, type Profile } from '../../apps/web/src/profiles.ts';
import { Metric, actAs, num as n, Problem, REASONS, useLoad, when } from '../../apps/web/src/ui.tsx';
import type { InitiativeT, Page } from '../../packages/contracts/index.ts';
import { MATCH_TASK } from '../agents/answers.ts';
import type { ChoicesT, MatchAdviceT } from '../agents/contract.ts';
import { evidenceLines } from '../agents/evidence.ts';
import type { ImportT, PartyGoldT, PartyLayersT, PartyLineageT, PartyMatchT, PartyRowT, PartySourceT, ReconciliationT } from './contract.ts';
import { ASK, MERGE } from './matching.ts';
import { DataPage } from './page.tsx';
import './design.css';

const pct = (x: number) => `${Math.round(x * 100)}%`, P = '/modules/data/parties';
/** "policy-admin" as a name to read. */
const system = (code: string) => { const s = code.replace(/-/g, ' '); return s.length <= 3 ? s.toUpperCase() : s[0]!.toUpperCase() + s.slice(1); };
const words = (code: string) => { const s = code.replace(/_/g, ' '); return s[0]!.toUpperCase() + s.slice(1); };
const RULES: Record<string, string> = { exact_email: 'Same email', exact_phone: 'Same phone', name_postcode: 'Name and postcode', accepted: 'Accepted by a person' };
const Card = ({ title, chip, children }: { title: string; chip?: ReactNode; children: ReactNode }) => <section><div className="card-head"><h2>{title} {chip}</h2></div>{children}</section>;
const Label = ({ value }: { value: string }) => <span className={`dp-label-chip ${value === 'internal' ? '' : 'sensitive'}`}>{words(value)}</span>;

/** Everything the page reads about parties, loaded once and again after a decision. */
function useParties() {
  const layers = useLoad<PartyLayersT>(`${P}/layers`), sources = useLoad<{ items: PartySourceT[] }>(`${P}/sources`), matches = useLoad<{ items: PartyMatchT[] }>(`${P}/matches`), gold = useLoad<{ items: PartyGoldT[] }>(`${P}/gold`);
  const work = useLoad<ReconciliationT>('/modules/data/reconciliation'), files = useLoad<Page<ImportT>>('/modules/data/imports');
  return { layers: layers.data, sources: sources.data?.items, matches: matches.data?.items, gold: gold.data?.items, work: work.data, files: files.data?.items, error: layers.error ?? sources.error ?? matches.error ?? gold.error, landedError: work.error ?? files.error,
    reload: () => { layers.reload(); sources.reload(); matches.reload(); gold.reload(); }, reloadLanded: () => { work.reload(); files.reload(); } };
}
type Parties = ReturnType<typeof useParties>;

/** Bands from left to right. The height of a band is its share of the rows, so the picture is the numbers. */
function Flow({ l, work }: { l: PartyLayersT; work?: ReconciliationT }) {
  const src = [...l.sources.map(s => ({ id: s.source, name: system(s.source), rows: s.received })), ...(work?.rows.inLoadedFiles ? [{ id: 'work export', name: 'Work export', rows: work.rows.inLoadedFiles }] : [])];
  const total = src.reduce((s, x) => s + x.rows, 0), kept = l.silver.rows + (work?.rows.accepted ?? 0), aside = total - kept;
  if (!total) return <p className="empty">No file has been loaded yet.</p>;
  const H = 300, pad = 6, top = 26, sw = 250, w = 190, col = [0, 330, 580, 830], scale = (H - pad * (src.length - 1)) / total; let y = top, into = top;
  const boxes = src.map(s => { const box = { ...s, y, h: s.rows * scale }; y += box.h + pad; return box; });
  const share = (rows: number) => H * rows / total, silver = { y: top, h: share(kept) }, gold = { h: Math.max(share(l.gold.records), 66), y: top }, party = share(l.silver.rows), low = top + H + 26;
  const band = (x1: number, y1: number, h1: number, x2: number, y2: number, h2: number, cls: string, key: string) => { const m = (x1 + x2) / 2; return <path key={key} className={`dp-band ${cls}`} d={`M${x1},${y1} C${m},${y1} ${m},${y2} ${x2},${y2} L${x2},${y2 + h2} C${m},${y2 + h2} ${m},${y1 + h1} ${x1},${y1 + h1} Z`} />; };
  const node = (x: number, at: { y: number; h: number }, cls: string, name: string, lines: string[]) => <g key={name}><rect className={`dp-node ${cls}`} x={x} y={at.y} width={w} height={at.h} rx={6} /><text x={x + 12} y={at.y + 24} className="dp-label big">{name}</text>{lines.map((t, i) => <text key={t} x={x + 12} y={at.y + 43 + i * 16} className="dp-sub">{t}</text>)}</g>;
  return <svg className="dp-flow" viewBox={`0 0 ${col[3]! + w} ${H + top + 70}`} role="img" aria-label={`${src.length} sources sent ${n(total)} rows, which are kept as received in bronze. ${n(kept)} were cleaned into silver; ${n(aside)} were set aside as unreadable or sent twice. ${n(l.silver.rows)} party rows became ${n(l.gold.records)} records in gold.`}>
    {['Loaded from', 'Bronze: as received', 'Silver: cleaned', 'Gold: one record each'].map((t, i) => <text key={t} x={col[i]!} y={12} className="dp-col">{t}</text>)}
    {boxes.map(s => { const h2 = share(s.rows), y2 = into; into += h2; return band(sw, s.y, s.h, col[1]!, y2, h2, 'in', s.id); })}
    {band(col[1]! + w, top, silver.h, col[2]!, silver.y, silver.h, 'mid', 'bs')}
    {aside > 0 && band(col[1]! + w, top + silver.h, H - silver.h, col[2]!, low, 22, 'bad', 'bq')}
    {l.silver.rows > 0 && band(col[2]! + w, silver.y, party, col[3]!, gold.y, gold.h, 'mid', 'sg')}
    {boxes.map(s => <g key={s.id}><rect className="dp-node source" x={0} y={s.y} width={sw} height={s.h} rx={4} /><text x={8} y={s.y + Math.min(s.h / 2 + 4, 15)} className="dp-label">{s.name}</text>{s.h > 34 && <text x={8} y={s.y + 31} className="dp-sub">{n(s.rows)} rows, loaded as a file</text>}</g>)}
    {node(col[1]!, { y: top, h: H }, 'bronze', 'Bronze', [`${n(total)} rows`, 'Each with its file and hash'])}
    {node(col[2]!, silver, 'silver', 'Silver', [`${n(kept)} cleaned rows`, `${n(l.silver.rows)} of them parties`])}
    {node(col[3]!, gold, 'gold', 'Gold', [`${n(l.gold.records)} party records`, `from ${n(l.silver.rows)} rows`])}
    {aside > 0 && <g><rect className="dp-node bad" x={col[2]!} y={low} width={290} height={22} rx={4} /><text x={col[2]! + 8} y={low + 15} className="dp-label">{n(aside)} set aside: unreadable or sent twice</text></g>}
  </svg>;
}

// The architecture as lanes on a board, for the page about infrastructure too. It draws what runs: files that are loaded, one database, and the modules that read from it.
export function Architecture({ p }: { p: Profile }) {
  const layers = useLoad<PartyLayersT>(`${P}/layers`), src = layers.data?.sources ?? [];
  return <div className="ar-board"><div className="ar-lanes">
    <div className="ar-lane"><h3>01 · Source systems</h3>{src.map(s => <div className="ar-node" key={s.source}><b>{system(s.source)}</b><span>{n(s.received)} rows in {s.files} {s.files === 1 ? 'file' : 'files'}</span></div>)}<div className="ar-node"><b>Work export</b><span>{p.item.many}</span></div></div>
    <div className="ar-arrow"><span>a file</span></div>
    <div className="ar-lane"><h3>02 · Load</h3><div className="ar-node hero five"><b>File loads</b><span>Sent by an operator</span><ul><li>The text is kept exactly as received, with its hash</li><li>A file without its key columns is refused whole</li><li>A changed layout waits for a second person</li><li>Nothing writes to a source</li></ul></div></div>
    <div className="ar-arrow"><span>file hash</span></div>
    <div className="ar-lane wide"><h3>03 · Database</h3><div className="ar-node hero pg"><b>PostgreSQL</b><span>One database, row-level security on every table</span>
      <div className="ar-schemas"><div className="ar-schema bronze"><b>bronze</b><span>As received</span></div><i>›</i><div className="ar-schema silver"><b>silver</b><span>Cleaned, labelled</span><em>Record matching<small>exact keys · likeness of names</small></em></div><i>›</i><div className="ar-schema gold"><b>gold</b><span>One record for each party</span></div></div>
      <div className="ar-side"><span>quarantine</span><span>lineage</span><span>audit log</span></div></div></div>
    <div className="ar-arrow"><span>policy check</span></div>
    <div className="ar-lane"><h3>04 · Read by</h3>{['Agent Platform', 'AI Infrastructure', 'Executive Management'].map(m => <div className="ar-node use" key={m}><b>{m}</b></div>)}</div></div>
    <div className="ar-rail"><b>Checked at every arrow</b><span>Every load has its file hash</span><span>Restricted rows labelled on arrival</span><span>{p.sensitive.split(',')[0]} never reach a model</span><span>Proposer is never approver</span></div></div>;
}

const Side = ({ r }: { r: PartyRowT }) => <div className="dp-side"><small>{system(r.source)}</small><strong>{r.name ?? 'Restricted record'}</strong>
  {r.classification === 'restricted' ? <span>Its text is not shown. Decide from the score and the reasons.</span> : <>{r.email && <span>{r.email}</span>}{r.phone && <span>{r.phone}</span>}{r.postcode && <span>Postcode {r.postcode}</span>}</>}
  <span className="mono">{r.externalId} · {r.file.fileName}, row {r.file.row}</span></div>;
/** The pairs the rules could not settle, side by side. A reviewer decides; from any other seat the page decides as the company's reviewer and comes back.
 * The record matcher, an agent, may be asked what it would recommend: it is started by an operator, it shows what it rests on, and it decides nothing. */
function Matching({ d, can, session }: { d: Parties } & Pick<ModulePageProps, 'can' | 'session'>) {
  const [busy, setBusy] = useState(''), [error, setError] = useState<RequestError>(), own = can('mapping.approve'), starts = can('run.start') && can('case.triage');
  const advice = useLoad<{ items: MatchAdviceT[] }>(can('run.read') ? '/modules/agents/recommendations' : null, a => a.items.some(x => x.status === 'queued' || x.status === 'running')), runs = advice.data?.items ?? [];
  // Only an operator starts a run. The agent is the active record matcher of the company, and the run belongs to its record-matching initiative.
  const consult = async (m: PartyMatchT) => {
    setBusy(`ask ${m.id}`); setError(undefined);
    const begin = async () => {
      const [{ matchers }, { items }] = await Promise.all([api<ChoicesT>('GET', '/modules/agents/choices'), api<Page<InitiativeT>>('GET', '/initiatives')]);
      const agent = matchers.find(a => !a.missingModels.length && a.models.length), idea = items.find(i => i.status === 'approved' && /record|match/i.test(i.title)) ?? items.find(i => i.status === 'approved');
      if (!agent || !idea) throw new RequestError(409, { code: 'conflict', reason: 'agent_not_active', message: 'No record matcher can run. It needs an active version with an approved model, and an approved initiative.', correlationId: '' });
      await api('POST', '/runs', { initiativeId: idea.id, task: MATCH_TASK, input: { matchId: m.id, agentVersionId: agent.versionId } });
    };
    try { if (starts) await begin(); else await actAs(session, 'operator', begin, 'start it'); } catch (x) { setError(x as RequestError); }
    setBusy(''); advice.reload();
  };
  const waiting = (d.matches ?? []).filter(m => m.status === 'proposed'), settled = (d.matches ?? []).filter(m => m.status !== 'proposed').slice(0, 6);
  // Whoever imported a row may not decide on it, and an operator never approves. So the reviewer of the company decides, and the page goes back to whoever was looking.
  const decide = async (m: PartyMatchT, accept: boolean) => {
    setBusy(m.id); setError(undefined);
    try {
      if (own) await api('POST', `${P}/matches/${m.id}/decide`, { accept });
      else await actAs(session, 'reviewer', () => api('POST', `${P}/matches/${m.id}/decide`, { accept }), 'decide it');
    } catch (x) { setError(x as RequestError); }
    setBusy(''); d.reload(); advice.reload();
  };
  /** What the record matcher said about a pair, newest first: its recommendation, a run still on its way, or why the last one stopped. */
  const advised = (m: PartyMatchT) => {
    const mine = runs.filter(a => a.matchId === m.id), a = mine.find(x => x.recommendation), going = !a && mine.some(x => x.status === 'queued' || x.status === 'running'), stopped = !a && !going ? mine[0]?.reasonCode : null;
    if (!advice.data) return null;
    return <div className="dp-advice">{a ? <><b className={a.recommendation!}>Record matcher suggests: {a.recommendation}</b>
      {a.evidence && <ul>{evidenceLines(a.evidence).map(l => <li key={l}>{l}</li>)}</ul>}
      {a.explanation && <p><small>The model's reply</small>{a.explanation}</p>}
      {a.reason && <p><small>{a.reason === 'record_restricted' ? 'Why' : 'No reply from the model'}</small>{a.reason === 'record_restricted' ? 'A restricted record is not read by the agent, and no model was asked.' : REASONS[a.reason] ?? a.reason}</p>}
      <small>Asked by {a.startedBy}, {when(a.createdAt)}</small></>
      : going ? <span>The record matcher is reading this pair…</span>
      : <>{stopped && <span>The record matcher stopped: {(REASONS[stopped] ?? stopped).toLowerCase()}</span>}<button disabled={!!busy} onClick={() => void consult(m)}>{busy === `ask ${m.id}` ? 'Asking…' : starts ? 'Ask the record matcher' : 'Ask the record matcher, as the operator'}</button></>}</div>;
  };
  const outcome = (m: PartyMatchT) => m.status === 'accepted' ? `Merged by ${m.decidedBy}` : m.status === 'rejected' ? `Kept apart by ${m.decidedBy}` : 'Became one record by another merge';
  return <div className="ar-match"><div><Problem error={error} />
    {waiting.length ? waiting.map(m => <div className="dp-pair" key={m.id}><div className="dp-pair-sides"><Side r={m.left} /><i>the same?</i><Side r={m.right} /></div>
      <div className="dp-pair-foot"><div><span className="ar-bar"><i style={{ width: pct(m.score) }} className="low" /></span><b>{pct(m.score)}</b> <span className="ar-ask">{RULES[m.rule]}: close, not certain</span>
        <span className="dp-why">Names {pct(m.reasons.name)} alike · postcode {m.reasons.postcode} · no email or phone in common</span></div>
        <div className="actions"><button className="primary" disabled={!!busy} onClick={() => void decide(m, true)}>{busy === m.id ? 'Deciding…' : own ? 'Accept' : 'Accept, as the reviewer'}</button><button disabled={!!busy} onClick={() => void decide(m, false)}>Keep apart</button></div></div>{advised(m)}</div>)
      : <p className="empty">{d.matches ? 'No pair is waiting for a person.' : ''}</p>}
    {settled.length > 0 && <div className="scroll"><table><thead><tr><th>Pair</th><th className="num">Score</th><th>Outcome</th></tr></thead><tbody>{settled.map(m => <tr key={m.id}><td>{m.left.name ?? 'Restricted record'} <span className="sub">{m.right.name ?? 'Restricted record'}</span></td><td className="num">{pct(m.score)}</td><td>{outcome(m)}</td></tr>)}</tbody></table></div>}</div>
    <ol className="ar-steps"><li><b>The same email or phone</b>Two rows with one of them are one record. Case, spaces and the way a number is written do not count.</li><li><b>Name and postcode</b>The names are compared without legal forms, punctuation or word order. At {pct(MERGE)} or more with the postcode, the rows are merged.</li>
      <li><b>A person decides the rest</b>From {pct(ASK)} up to {pct(MERGE)} nothing is merged without a yes, and never by the person who loaded the rows.</li><li><b>No is remembered</b>A pair that was kept apart is not asked about again. Below {pct(ASK)} rows stay apart without a question.</li></ol></div>;
}

/** What the platform holds today: the export of work that was uploaded, row by row. */
function Landed({ p, d }: { p: Profile; d: Parties }) {
  const t = d.work, newest = d.files?.[0];
  if (!t) return <Problem error={d.landedError} />;
  const reasons = Object.entries(t.reasons).sort((a, b) => b[1] - a[1]), share = (x: number) => t.rows.inLoadedFiles ? `${Math.round(x / t.rows.inLoadedFiles * 100)}%` : '—';
  return <Card title={`Landed today: ${p.item.many}`} chip={<span className={`status ${t.balanced ? 'approved' : ''}`}>{t.balanced ? 'Every row accounted for' : 'Rows do not add up'}</span>}>
    <div className="key-numbers"><Metric label="Files loaded" value={<>{t.files.loaded}</>} detail={<>{t.files.held ? `${t.files.held} held for a changed layout` : newest ? newest.fileName : 'None held'}</>} tab="File imports" /><Metric label="Rows received" value={<>{n(t.rows.inLoadedFiles)}</>} detail={<>Kept as they arrived, with the file's hash</>} tab="File imports" />
      <Metric label="Accepted" value={<>{n(t.rows.accepted)}</>} detail={<>{share(t.rows.accepted)} became a record</>} tab="File imports" /><Metric label="Set aside" value={<>{n(t.rows.duplicates + t.rows.quarantined)}</>} detail={<>{t.rows.duplicates} sent twice, {t.rows.quarantined} quarantined{reasons[0] ? `: ${reasons[0][0].replace(/_/g, ' ')}` : ''}</>} tab="File imports" />
      <Metric label="Labelled restricted" value={<>{n(t.cases.restricted)}</>} detail={<>Of {n(t.cases.total)}. Their text reaches no model</>} tab="Security" /></div></Card>;
}
function Overview({ p, d, can, session }: { p: Profile; d: Parties } & Pick<ModulePageProps, 'can' | 'session'>) {
  const l = d.layers;
  return <><Landed p={p} d={d} /><Problem error={d.error} />
    {l && <><Card title={`Parties from ${l.sources.length} source ${l.sources.length === 1 ? 'system' : 'systems'}`} chip={<span className={`status ${l.balanced ? 'approved' : ''}`}>{l.balanced ? 'Every row accounted for' : 'Rows do not add up'}</span>}>
      <div className="key-numbers"><Metric label="Rows received" value={<>{n(l.bronze.received)}</>} detail={<>In {l.bronze.files} {l.bronze.files === 1 ? 'file' : 'files'}, kept as they arrived</>} tab="Bronze, silver, gold" /><Metric label="Cleaned rows" value={<>{n(l.silver.rows)}</>} detail={<>{l.bronze.quarantined} unreadable, {l.bronze.duplicates} sent twice</>} tab="Bronze, silver, gold" />
        <Metric label="Records after matching" value={<>{n(l.gold.records)}</>} detail={<>{n(l.gold.fromSeveral)} made from several rows</>} tab="Bronze, silver, gold" /><Metric label="Merged by a rule" value={<>{n(l.matching.autoMerged)}</>} detail={<>{l.matching.acceptedByPerson} more accepted by a person</>} target="Record matching: one record from many systems" />
        <Metric label="Waiting for a person" value={<>{n(l.matching.waiting)}</>} detail={<>{l.matching.keptApart} kept apart for good</>} target="Record matching: one record from many systems" /></div></Card>
      <Card title="From source system to one record"><Flow l={l} work={d.work} /></Card></>}
    <Card title="What this is, in one paragraph"><p className="dp-prose">Each system a company already runs sends a file. Every row lands unchanged in <b>bronze</b>, with the file it came in and that file's hash. In <b>silver</b> a row is cleaned, typed and labelled, and a row that cannot be read is set aside with its reason instead of being dropped. <b>Gold</b> is one record for each real party, however many systems hold it, and every record can be followed back to the rows and files it was made from. What the rules cannot settle waits for a second person.</p><p className="dp-prose dp-guard"><b>At {p.company}:</b> {p.sensitive.toLowerCase()}. {p.boundary}</p></Card>
    <Card title="Record matching: one record from many systems" chip={l && l.matching.waiting > 0 ? <span className="status">{l.matching.waiting} waiting</span> : undefined}><Matching d={d} can={can} session={session} /></Card></>;
}
function Sources({ d }: { d: Parties }) {
  const work = d.files ?? [], list = [...(d.sources ?? []).map(s => ({ id: s.source, name: system(s.source), kind: 'Party records', rows: s.received, files: s.files, last: s.lastLoadedAt as string | null,
    loads: s.loads.map(f => ({ id: f.id, fileName: f.fileName, fileHash: f.fileHash, rows: f.rows, accepted: f.accepted, aside: f.duplicates + f.quarantined, at: f.createdAt as string | null, by: f.importedBy })) })),
  ...(work.length ? [{ id: 'work export', name: 'Work export', kind: 'Work to sort', rows: work.reduce((s, f) => s + f.rows, 0), files: work.length, last: work.map(f => f.loadedAt).find(Boolean) ?? null,
    loads: work.map(f => ({ id: f.id, fileName: f.fileName, fileHash: f.fileHash, rows: f.rows, accepted: f.accepted, aside: f.duplicates + f.quarantined, at: f.loadedAt, by: f.importedBy })) }] : [])];
  const [open, setOpen] = useState(''), s = list.find(x => x.id === open) ?? list[0];
  if (!s) return <Card title="Sources"><Problem error={d.error} /><p className="empty">{d.sources ? 'No file has been loaded yet.' : ''}</p></Card>;
  return <Card title="Sources">
    <div className="dp-sources"><div className="dp-source-list">{list.map(x => <button key={x.id} aria-pressed={x.id === s.id} onClick={() => setOpen(x.id)}><small>{x.kind}</small><strong>{x.name}</strong><span>{x.files} {x.files === 1 ? 'file' : 'files'} · {n(x.rows)} rows</span><span>{x.last ? `Last load ${when(x.last)}` : 'Held, not loaded'}</span></button>)}</div>
      <div className="scroll"><table><thead><tr><th>File</th><th className="num">Rows</th><th className="num">Kept</th><th className="num">Set aside</th><th>Loaded</th><th>By</th><th>Hash</th></tr></thead>
        <tbody>{s.loads.map(f => <tr key={f.id}><td className="mono">{f.fileName}</td><td className="num">{n(f.rows)}</td><td className="num">{n(f.accepted)}</td><td className="num">{n(f.aside)}</td><td>{f.at ? when(f.at) : 'Held for a changed layout'}</td><td>{f.by}</td><td className="mono">{f.fileHash.slice(0, 12)}</td></tr>)}</tbody></table>
        </div></div></Card>;
}

/** One record, back to the rows and files it was made from. */
function Lineage({ id }: { id: string }) {
  const { data: g, error } = useLoad<PartyLineageT>(`${P}/gold/${id}`);
  if (!g) return <Problem error={error} />;
  const at = (silverId: string) => { const m = g.members.find(x => x.silverId === silverId); return m ? `${system(m.source)} ${m.externalId}` : 'another row'; };
  return <div className="dp-lineage"><h3>{g.name ?? 'Restricted record'} <Label value={g.classification} /></h3>
    <div className="scroll"><table><thead><tr><th>System</th><th>As received (bronze)</th><th>Cleaned (silver)</th><th>File and row</th><th>Why it is in this record</th></tr></thead>
      <tbody>{g.members.map(m => <tr key={m.silverId}><td>{system(m.source)}<span className="sub mono">{m.externalId}</span></td>
        <td className="mono">{m.raw ? m.raw.filter(Boolean).join(' · ') : 'Not shown: restricted'}</td>
        <td>{m.nameKey === null ? 'Not shown: restricted' : <>{m.nameKey}<span className="sub">{[m.email, m.phone, m.postcode].filter(Boolean).join(' · ')}</span></>}</td>
        <td className="mono">{m.file.fileName}, row {m.file.row}<span className="sub">{m.fileHash.slice(0, 12)} · {m.importedBy}</span></td>
        <td>{m.joined ? <>{RULES[m.joined.rule]}, {pct(m.joined.score)}<span className="sub">With {at(m.joined.otherSilverId)}{m.joined.decidedBy ? `, decided by ${m.joined.decidedBy}` : ''}</span></> : 'The first row of this record'}</td></tr>)}</tbody></table></div></div>;
}
function Pipeline({ d }: { d: Parties }) {
  const l = d.layers, [open, setOpen] = useState('');
  if (!l) return <Problem error={d.error} />;
  const layers: { id: string; name: string; says: string; rows: [string, number][] }[] = [
    { id: 'bronze', name: 'Bronze', says: 'Exactly as received. Nothing is changed or thrown away, and every row keeps its file and that file\'s hash.', rows: [['Files', l.bronze.files], ['Rows received', l.bronze.received], ...l.sources.map(s => [`From ${system(s.source)}`, s.received] as [string, number])] },
    { id: 'silver', name: 'Silver', says: 'Cleaned and typed: names without legal forms and punctuation, emails in lower case, phones as digits. Each row points to its bronze row.', rows: [['Cleaned rows', l.silver.rows], ['Sent twice', l.bronze.duplicates], ['Unreadable, set aside', l.bronze.quarantined], ...Object.entries(l.reasons).map(([r, c]) => [`· ${words(r)}`, c] as [string, number]), ['Labelled restricted', l.silver.restricted]] },
    { id: 'gold', name: 'Gold', says: 'One record for each real party. Every record points to the silver rows it was made from, with the rule and the score of each merge.', rows: [['Records', l.gold.records], ['Made from several rows', l.gold.fromSeveral], ...Object.entries(l.matching.byRule).map(([r, c]) => [`Merged: ${(RULES[r] ?? r).toLowerCase()}`, c] as [string, number]), ['Accepted by a person', l.matching.acceptedByPerson], ['Waiting for a person', l.matching.waiting], ['Kept apart by a person', l.matching.keptApart], ['Restricted records', l.gold.restricted]] }];
  return <><Card title="Bronze, silver, gold" chip={<span className={`status ${l.balanced ? 'approved' : ''}`}>{l.balanced ? `${n(l.bronze.received)} received = ${n(l.silver.rows)} cleaned + ${n(l.bronze.quarantined)} set aside + ${n(l.bronze.duplicates)} sent twice` : 'Rows do not add up'}</span>}>
    <div className="dp-layers">{layers.map(x => <div key={x.id} className={`dp-layer ${x.id}`}><h3>{x.name}</h3><p>{x.says}</p>
      <table><tbody>{x.rows.map(r => <tr key={r[0]}><td>{r[0]}</td><td className="num">{n(r[1])}</td></tr>)}</tbody></table></div>)}</div></Card>
    <Card title="Gold records, and where each came from">{d.gold?.length ? <><div className="scroll dp-gold"><table><thead><tr><th>Record</th><th>Held by</th><th className="num">Rows</th><th>Label</th></tr></thead>
      <tbody>{d.gold.map(g => <tr key={g.id} className={g.id === open ? 'open' : ''}><td><button className="dp-link" aria-expanded={g.id === open} onClick={() => setOpen(g.id === open ? '' : g.id)}>{g.name ?? 'Restricted record'}</button></td><td>{g.sources.map(system).join(', ')}</td><td className="num">{g.rows}</td><td><Label value={g.classification} /></td></tr>)}</tbody></table></div>
      {open && <Lineage key={open} id={open} />}</> : <p className="empty">{d.gold ? 'No record yet.' : ''}</p>}</Card></>;
}
/** Only what the platform does today, each where it happens. */
const CONTROLS: { stage: string; items: [string, string][] }[] = [
  { stage: 'Load', items: [['A file is read whole or not at all', 'A file whose quoting is broken, or that does not name its key columns, is refused and nothing of it is saved.'], ['A changed layout stops the load', 'New or missing columns in the work export hold the file until one person proposes a mapping and another approves it.'], ['Only an operator loads', 'Policy decides who may load a file, and every refusal is recorded.']] },
  { stage: 'Land (bronze)', items: [['Proof of what arrived', 'Each file is kept with its hash, so a number can be traced to the file it came from.'], ['Organizations kept apart', 'The database itself refuses a query that reaches another organization\'s rows.'], ['Rows are added, never removed', 'The platform\'s own database role cannot delete or rewrite a row that has landed.']] },
  { stage: 'Clean (silver)', items: [['Bad rows are set aside, not dropped', 'Every row is cleaned, a repeat, or quarantined with a reason that does not repeat its text.'], ['Restricted on arrival', 'A row that any file calls restricted is labelled on the way in.'], ['A label only goes up', 'What was once restricted stays restricted, and the database refuses to take the label away.']] },
  { stage: 'Match and serve (gold)', items: [['Every merge is explained', 'Each merge records the rule that fired and its score, in plain code and without a model.'], ['A second person for what is not certain', 'A close pair waits for a reviewer, who is never the person that loaded the rows.'], ['Restricted text stays hidden', 'A record with a restricted row shows no text, and none of it is written to an event or a decision.'], ['Lineage both ways', 'From a record back to its rows and files, and from a file\'s row forward to its record.']] },
];
function Security() {
  return <Card title="Security of the pipeline">
    <div className="dp-controls">{CONTROLS.map((c, i) => <div key={c.stage}><h3><span className="story-n">{i + 1}</span>{c.stage}</h3>{c.items.map(([name, what]) => <div key={name} className="dp-control"><strong>{name}</strong><p>{what}</p></div>)}</div>)}</div></Card>;
}

const TABS = [['overview', 'Overview'], ['sources', 'Sources'], ['pipeline', 'Bronze, silver, gold'], ['security', 'Security'], ['imports', 'File imports']] as const;
export function DataDesignPage(props: ModulePageProps) {
  const p = useProfile(), [tab, setTab] = useState<typeof TABS[number][0]>('overview'), d = useParties();
  return <div className="dp"><div className="page-head"><div><h1>Data Platform</h1></div></div>
    <div className="module-tabs" role="group" aria-label="Part of the Data Platform">{TABS.map(([id, name]) => <button key={id} aria-pressed={tab === id} onClick={() => { if (id === 'overview' && tab !== id) d.reloadLanded(); /* A file may have been imported meanwhile. */ setTab(id); }}>{name}</button>)}</div>
    <div className="module-tab-panel">{tab === 'overview' ? <Overview p={p} d={d} can={props.can} session={props.session} /> : tab === 'sources' ? <Sources d={d} /> : tab === 'pipeline' ? <Pipeline d={d} /> : tab === 'security' ? <Security /> : <div className="dp-live"><DataPage {...props} /></div>}</div></div>;
}
