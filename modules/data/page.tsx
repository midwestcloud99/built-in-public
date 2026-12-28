import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, RequestError } from '../../apps/web/src/api.ts';
import type { ModulePageProps } from '../../apps/web/src/modules.ts';
import { Problem, Status, useLoad, when } from '../../apps/web/src/ui.tsx';
import type { Page } from '../../packages/contracts/index.ts';
import type { ImportDetailT, ImportT, MappingT, ReconciliationT } from './contract.ts';
import { FIELDS, MAX_REQUEST_BYTES } from './fields.ts';
import './page.css';

const BASE = '/modules/data';
const REASONS: Record<string, string> = {
  missing_reference: 'No reference', wrong_organization: 'Belongs to another organization', invalid_date: 'Date not valid', assigned_before_opened: 'Assigned before it was opened',
  conflicting_duplicate: 'Conflicts with an earlier row', changed_existing_case: 'Would change a saved case', wrong_column_count: 'Wrong number of values', unclear_row: 'Wrong number of values, no case found', invalid_value: 'Value not valid',
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const outcome = (i: ImportT) => i.status === 'held' ? `${i.fileName} is held because its columns are not the expected ones.` : `${i.fileName}: ${i.accepted} accepted, ${plural(i.duplicates, 'duplicate')}, ${i.quarantined} quarantined.`;

/** The file's text exactly as stored, including any byte order mark, so the server's hash matches the file. */
async function readText(file: File) {
  const refuse = (message: string) => { throw new RequestError(0, { code: 'invalid', reason: 'invalid_file', message, correlationId: '' }); };
  if (file.size > MAX_REQUEST_BYTES) refuse('The file is too large. One import can be about 15 KB. Split it and keep the header in each part.');
  let csv = '';
  try { csv = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer()); } catch { refuse('The file is not UTF-8 text. Save it as "CSV UTF-8" and try again.'); }
  const body = { fileName: file.name, csv };
  if (new TextEncoder().encode(JSON.stringify(body)).length > MAX_REQUEST_BYTES) refuse('The file is too large. One import can be about 15 KB. Split it and keep the header in each part.');
  return body;
}

export function DataPage({ can, session }: ModulePageProps) {
  const [pages, setPages] = useState<string[]>([]), before = pages.at(-1);
  const imports = useLoad<Page<ImportT>>(`${BASE}/imports${before ? `?before=${before}` : ''}`), totals = useLoad<ReconciliationT>(`${BASE}/reconciliation`);
  const [error, setError] = useState<RequestError>(), [busy, setBusy] = useState(false), [note, setNote] = useState(''), [open, setOpen] = useState<string>(), notice = useRef<HTMLDivElement>(null);
  // The form or button that was used may be gone, so focus goes to the result. That also brings it into view.
  useEffect(() => { if (note || error) notice.current?.focus(); }, [note, error]);
  const act = async (work: () => Promise<string>) => {
    setBusy(true); setError(undefined); setNote('');
    try { setNote(await work()); } catch (x) { setError(x as RequestError); }
    setBusy(false); imports.reload(); totals.reload();
  };
  const upload = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); const form = e.currentTarget, file = new FormData(form).get('file') as File;
    void act(async () => { const done = await api<ImportT>('POST', `${BASE}/imports`, await readText(file)); form.reset(); setPages([]); setOpen(done.status === 'loaded' ? done.id : undefined); return outcome(done); });
  };
  const propose = (i: ImportT, fields: Record<string, string>) => act(async () => { await api('POST', `${BASE}/imports/${i.id}/mapping`, { fields }); return 'The mapping is waiting for approval by someone else.'; });
  const approve = (m: MappingT, importIds: string[]) => act(async () => { const { imports: done } = await api<{ imports: ImportT[] }>('POST', `${BASE}/mappings/${m.id}/approve`, { importIds }); return `Mapping version ${m.version} is approved. ${done.map(outcome).join(' ')}`; });
  const items = imports.data?.items ?? [], held = items.filter(i => i.status === 'held');
  // Files with the same columns share one mapping, so they are shown and decided together.
  const layout = (i: ImportT) => JSON.stringify([...i.columns].sort()), groups = [...new Set(held.map(layout))].map(l => held.filter(i => layout(i) === l));
  return <div className="data"><h1>Data Platform</h1>
    <div ref={notice} tabIndex={-1} className="notice"><Problem error={error ?? imports.error ?? totals.error} /><p role="status" className="done">{note}</p></div>
    {can('data.import') && <section><h2>Import a file</h2><form className="propose" onSubmit={upload}>
      <label>CSV file, up to about 15 KB<input name="file" type="file" accept=".csv,text/csv" required /></label><button className="primary" disabled={busy}>Import file</button></form></section>}
    {!!groups.length && <section><h2>Held files</h2>{groups.map(g => <Held key={g[0]!.id} files={g} busy={busy} mayPropose={can('mapping.propose')} mayApprove={can('mapping.approve')} me={session.userId} propose={propose} approve={approve} />)}</section>}
    <section><h2>Files</h2>
      {imports.data && !items.length && <p className="empty">No files yet. {can('data.import') ? 'Import the first one above.' : 'An operator can import the first one.'}</p>}
      {!!items.length && <div className="files"><table><thead><tr><th>File</th><th>Status</th><th className="num">Accepted</th><th className="num">Duplicates</th><th className="num">Quarantined</th><th>Imported</th><th>Rows</th></tr></thead><tbody>
        {items.map(i => <tr key={i.id}><td>{i.fileName}</td><td><Status value={i.status} /></td>
          <td className="num" data-label="Accepted">{i.status === 'held' ? '–' : i.accepted}</td><td className="num" data-label="Duplicates">{i.status === 'held' ? '–' : i.duplicates}</td><td className="num" data-label="Quarantined">{i.status === 'held' ? '–' : i.quarantined}</td>
          <td>{i.importedBy}, {when(i.createdAt)}</td>
          <td>{i.status === 'loaded' ? <button aria-expanded={open === i.id} onClick={() => setOpen(open === i.id ? undefined : i.id)}>{open === i.id ? 'Hide' : 'Show'} {i.rows}<span className="sr"> rows of {i.fileName}, imported {when(i.createdAt)}</span></button> : `${i.rows} waiting`}</td></tr>)}</tbody></table></div>}
      {(before || imports.data?.nextCursor) && <p className="actions"><button disabled={!before} onClick={() => setPages(p => p.slice(0, -1))}>Newer</button> <button disabled={!imports.data?.nextCursor} onClick={() => setPages(p => [...p, imports.data!.nextCursor!])}>Older</button></p>}</section>
    {open && <Detail key={open} id={open} />}
    {totals.data && <Totals t={totals.data} />}</div>;
}

function Held({ files, busy, mayPropose, mayApprove, me, propose, approve }: { files: ImportT[]; busy: boolean; mayPropose: boolean; mayApprove: boolean; me: string; propose: (i: ImportT, fields: Record<string, string>) => void; approve: (m: MappingT, importIds: string[]) => void }) {
  // `waiting` also names files on other pages of the list, because approval loads those too.
  const file = files[0]!, m = file.mapping, waiting = file.waiting;
  const [editing, setEditing] = useState(false), [fields, setFields] = useState<Record<string, string>>(() => Object.fromEntries(FIELDS.map(f => [f, file.columns.includes(f) ? f : ''])));
  const unused = file.columns.filter(x => !Object.values(fields).includes(x)), form = useRef<HTMLFormElement>(null);
  const submit = (e: FormEvent) => { e.preventDefault(); propose(file, fields); setEditing(false); };
  return <div className="waiting"><h3>{waiting.map(f => f.fileName).join(', ')}</h3>
    <p>{file.missingColumns.length ? `Missing: ${file.missingColumns.join(', ')}. ` : ''}{file.unknownColumns.length ? `Not expected: ${file.unknownColumns.join(', ')}. ` : ''}Nothing is loaded until a mapping is approved.</p>
    {m && <><p><strong>Proposed mapping, version {m.version}</strong>, by {m.proposedBy}</p>
      <ul>{FIELDS.filter(f => m.fields[f] !== f).map(f => <li key={f}>{f} is filled from <strong>{m.fields[f]}</strong></li>)}<li>{m.ignored.length ? <>Not loaded: <strong>{m.ignored.join(', ')}</strong></> : 'Every column is loaded'}</li>{FIELDS.some(f => m.fields[f] === f) && <li>All other fields use the column with the same name</li>}</ul>
      {mayApprove && (m.proposedById === me ? <p className="empty">You proposed this mapping, so someone else must approve it.</p> : <button className="primary" disabled={busy} onClick={() => approve(m, waiting.map(f => f.id))}>Approve and load {plural(waiting.length, 'file')}</button>)}
      {!mayApprove && <p className="empty">Waiting for a reviewer to approve it.</p>}</>}
    {!m && !mayPropose && <p className="empty">Waiting for an operator to propose a mapping.</p>}
    {mayPropose && m && !editing && <button disabled={busy} onClick={() => { setEditing(true); setTimeout(() => form.current?.querySelector('select')?.focus()); }}>Propose a different mapping</button>}
    {mayPropose && (!m || editing) && <form ref={form} onSubmit={submit}>
      {FIELDS.map(f => <label key={f}>{f}<select required value={fields[f]} onChange={e => setFields({ ...fields, [f]: e.target.value })}><option value="">Choose a column</option>{file.columns.map(x => <option key={x} value={x}>{x}</option>)}</select></label>)}
      <p>{unused.length ? `Will not be loaded: ${unused.join(', ')}.` : 'Every column will be loaded.'}</p><button className="primary" disabled={busy}>Propose mapping</button></form>}</div>;
}

function Detail({ id }: { id: string }) {
  const { data, error } = useLoad<ImportDetailT>(`${BASE}/imports/${id}`);
  if (!data) return <Problem error={error} />;
  const bad = data.outcomes.filter(r => r.outcome === 'quarantined'), hidden = data.outcomes.filter(r => r.outcome !== 'quarantined' && r.detail), unclear = bad.filter(r => r.reason === 'unclear_row').map(r => r.row), uneven = bad.filter(r => r.reason === 'wrong_column_count');
  return <section aria-label={`Rows of ${data.fileName}`}><h2>Quarantined rows in {data.fileName}</h2>
    {unclear.length > 0 && <div className="problem"><p><strong>Look at {unclear.length === 1 ? 'row' : 'rows'} {unclear.join(', ')} in the file.</strong> The number of values is wrong, so no case of this organization can be read for certain. If a row calls a case restricted, that case may still be readable here. Correct the file and import it again.</p></div>}
    {uneven.length > 0 && <div className="problem"><p><strong>Check which {uneven.length === 1 ? 'case was' : 'cases were'} hidden:</strong> {uneven.map(r => `${r.reference ?? 'not named'} (row ${r.row})`).join(', ')}. The number of values is wrong, so the case was found by counting columns. If a row is about a different case, that case may still be readable here. Correct the file and import it again. A hidden case stays hidden.</p></div>}
    {!bad.length ? <p className="empty">No rows were quarantined.</p> : <div className="scroll stack rows" tabIndex={0} role="region" aria-label="Quarantined rows"><table><thead><tr><th className="num">Row</th><th>Reference</th><th>Reason</th><th>Detail</th></tr></thead><tbody>
      {bad.map(r => <tr key={r.row}><td className="num" data-label="Row">{r.row}</td><td data-label="Reference">{r.reference ?? (r.reason === 'missing_reference' ? 'None' : 'Not shown')}</td><td><strong>{REASONS[r.reason!] ?? r.reason}</strong></td><td>{r.detail}</td></tr>)}</tbody></table></div>}
    {hidden.length > 0 && <><h3>Loaded, with the text hidden</h3><p>These rows call their case internal, but another row does not. The case stays restricted.</p>
      <div className="scroll stack rows" tabIndex={0} role="region" aria-label="Rows with hidden text"><table><thead><tr><th className="num">Row</th><th>Reference</th><th>Why</th></tr></thead><tbody>
        {hidden.map(r => <tr key={r.row}><td className="num" data-label="Row">{r.row}</td><td data-label="Reference">{r.reference}</td><td>{r.detail}</td></tr>)}</tbody></table></div></>}
    <dl><div><dt>Rows in the file</dt><dd>{data.rows} (the header is row 1)</dd></div><div><dt>Mapping</dt><dd>{data.mapping ? `Version ${data.mappingVersion}, proposed by ${data.mapping.proposedBy}, approved by ${data.mapping.approvedBy}` : 'Version 1, the standard format'}</dd></div>
      <div><dt>File hash (SHA-256)</dt><dd className="mono">{data.fileHash}</dd></div></dl></section>;
}

function Totals({ t }: { t: ReconciliationT }) {
  const lines: [string, number | string][] = [
    ['Rows in loaded files', t.rows.inLoadedFiles], ['Accepted', t.rows.accepted], ['Duplicates ignored', t.rows.duplicates], ['Quarantined', t.rows.quarantined],
    ...Object.entries(t.reasons).map(([k, n]): [string, number] => [`Quarantined: ${REASONS[k] ?? k}`, n]),
    ['Cases saved', t.cases.total], ['Internal', t.cases.internal], ['Restricted', t.cases.restricted], ['Cases reassigned at least once', t.cases.reassigned], ['Reassignments', t.cases.reassignments],
    ['Median minutes to first assignment', t.cases.medianMinutesToFirstAssignment ?? 'No cases'], ['Triage minutes', t.cases.triageMinutes]];
  return <section><h2>Reconciliation</h2><p>{t.balanced ? 'Balanced: every row of every loaded file has one outcome, and every accepted row has its case.' : <strong>Not balanced: some rows or cases cannot be accounted for.</strong>}{t.files.held > 0 && ` ${plural(t.files.held, 'file is', 'files are')} held and not counted.`}</p>
    <div className="totals"><table><thead><tr><th>All loaded files</th><th className="num">Total</th></tr></thead><tbody>{lines.map(([k, v]) => <tr key={k}><td>{k}</td><td className="num">{v}</td></tr>)}</tbody></table></div></section>;
}
