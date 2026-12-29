import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, RequestError } from '../../apps/web/src/api.ts';
import type { ModulePageProps } from '../../apps/web/src/modules.ts';
import { Problem, useLoad, when } from '../../apps/web/src/ui.tsx';
import type { Page, Role } from '../../packages/contracts/index.ts';
import { ROLES } from '../../packages/contracts/roles.ts';
import type { AnswerT, DocumentT, ImportedT, NewDocumentT, SourceT } from './contract.ts';
import { readCorpus } from './corpus.ts';
import './page.css';

const BASE = '/modules/knowledge', MAX_REQUEST_BYTES = 16_000;
const title = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const REFUSED: Record<string, string> = { wrong_organization: 'belongs to another organization', not_on_access_list: 'your role is not on its access list', would_lose_access: 'the file leaves out your own role' };
const level = (a: { classification: string; readers: Role[] }) => `${a.classification}, read by ${ROLES.filter(r => a.readers.includes(r)).map(title).join(', ')}`;
const said = (i: ImportedT) => `${i.code}: ${{ loaded: `loaded as version ${i.version}`, new_version: `version ${i.version} is now current`, unchanged: 'already loaded, nothing changed', needs_confirmation: i.documentId ? `differs from version ${i.version} and was not saved` : `version ${i.version} was removed, and this one was not saved`, refused: `not loaded, ${REFUSED[i.reason!] ?? 'refused'}` }[i.outcome]}.${i.tightened ? ' The file is stricter, so the saved document was made stricter now.' : ''}${i.accessDiffers ? ' The file would allow more than is allowed here, and that was not applied.' : ''}${i.access && (i.tightened || i.accessDiffers || i.outcome === 'new_version' || i.outcome === 'loaded') ? ` ${i.outcome === 'needs_confirmation' && !i.documentId ? 'If you save it' : 'Now'}: ${level(i.access)}.` : ''}`;
const wrong = (message: string) => new RequestError(0, { code: 'invalid', reason: 'invalid_file', message, correlationId: '' });

type Turn = { id: number; question: string; answer?: AnswerT; error?: RequestError };

export function KnowledgePage({ can }: ModulePageProps) {
  const [tab, setTab] = useState<'chat' | 'documents'>('chat'), library = can('library.read');
  return <div className="knowledge">{library && <div className="module-tabs" role="group" aria-label="Part of the Knowledge Platform"><button aria-pressed={tab === 'chat'} onClick={() => setTab('chat')}>Chat</button><button aria-pressed={tab === 'documents'} onClick={() => setTab('documents')}>Documents</button></div>}
    <div className={library ? 'module-tab-panel' : undefined}>{tab === 'chat' || !library ? <Chat /> : <Documents mayManage={can('document.manage')} />}</div></div>;
}

function Chat() {
  const [turns, setTurns] = useState<Turn[]>([]), [busy, setBusy] = useState(false), [sources, setSources] = useState<Record<string, SourceT>>({});
  const end = useRef<HTMLDivElement>(null), box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [turns, sources]);
  const ask = (e?: FormEvent) => {
    e?.preventDefault(); const question = box.current!.value.trim(); if (question.length < 3 || busy) return;
    const id = Date.now(); box.current!.value = ''; setBusy(true); setTurns(t => [...t, { id, question }]);
    void api<AnswerT>('GET', `${BASE}/answer?q=${encodeURIComponent(question)}`).then(answer => setTurns(t => t.map(x => x.id === id ? { ...x, answer } : x)), error => setTurns(t => t.map(x => x.id === id ? { ...x, error: error as RequestError } : x))).finally(() => { setBusy(false); box.current?.focus(); });
  };
  const open = (id: string) => { if (sources[id]) setSources(({ [id]: _, ...rest }) => rest); else void api<SourceT>('GET', `${BASE}/passages/${id}`).then(s => setSources(x => ({ ...x, [id]: s })), () => undefined); };
  return <div className={`kn-chat${turns.length ? '' : ' empty'}`}><h1 className={turns.length ? 'sr' : ''}><span className="kn-mark" aria-hidden="true" />What do you need to know?</h1>
    {!!turns.length && <div className="kn-thread" aria-live="polite">{turns.map(t => <div key={t.id} className="kn-turn"><p className="kn-me">{t.question}</p>
      <div className="kn-reply"><span className="kn-mark" aria-hidden="true" /><div>{!t.answer && !t.error && <p className="kn-wait">Looking through your documents…</p>}<Problem error={t.error} />
        {t.answer && !t.answer.answered && <p>{t.answer.message}</p>}
        {t.answer?.passages.map((p, i) => <div className="kn-quote" key={p.id}><blockquote>{p.text}</blockquote>
          <button className="kn-cite" aria-expanded={!!sources[p.id]} onClick={() => open(p.id)}><b>{i + 1}</b>{p.code} · {p.title}</button>
          {sources[p.id] && <dl className="kn-source"><div><dt>Citation</dt><dd>{p.code}, version {p.version}, passage {p.number}{sources[p.id]!.currentVersion !== p.version ? ` (current is ${sources[p.id]!.currentVersion})` : ''}</dd></div><div><dt>Classification</dt><dd>{title(sources[p.id]!.classification)}</dd></div><div><dt>Loaded</dt><dd>By {sources[p.id]!.loadedBy}, {when(sources[p.id]!.loadedAt)}</dd></div><div><dt>SHA-256</dt><dd className="mono">{sources[p.id]!.contentHash.slice(0, 16)}…</dd></div></dl>}</div>)}</div></div></div>)}<div ref={end} /></div>}
    <form className="kn-composer" onSubmit={ask}><textarea ref={box} name="q" rows={2} maxLength={300} placeholder="Ask about your documents" aria-label="Question" onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) ask(e); }} />
      <div className="kn-bar"><span className="kn-scope">Only documents you may read</span><span className="hint">Quotes only, no model</span>
        <button className="kn-send" disabled={busy} aria-label="Send">↑</button></div></form></div>;
}

function Documents({ mayManage }: { mayManage: boolean }) {
  const [pages, setPages] = useState<string[]>([]), before = pages.at(-1), list = useLoad<Page<DocumentT>>(`${BASE}/documents${before ? `?before=${before}` : ''}`);
  const [error, setError] = useState<RequestError>(), [busy, setBusy] = useState(false), [notes, setNotes] = useState<string[]>([]), [editing, setEditing] = useState<DocumentT>();
  const [changed, setChanged] = useState<{ source: string; documents: (NewDocumentT & { access: NonNullable<ImportedT['access']>; removed: boolean })[] }>(), notice = useRef<HTMLDivElement>(null);
  useEffect(() => { if (notes.length || error) notice.current?.focus(); }, [notes, error]);
  const act = async (work: () => Promise<string[]>) => {
    setBusy(true); setError(undefined); setNotes([]);
    try { setNotes(await work()); setEditing(undefined); } catch (x) { setError(x as RequestError); }
    setBusy(false); list.reload();
  };
  const send = async (source: string, documents: NewDocumentT[]) => {
    const { items } = await api<{ items: ImportedT[] }>('POST', `${BASE}/documents`, { source, documents });
    // What is confirmed is this text replacing this version; if either is out of date the server refuses.
    const waiting = items.flatMap(i => i.outcome === 'needs_confirmation' ? [{ ...documents.find(d => d.code === i.code)!, replaces: i.version!, revision: i.revision!, access: i.access!, removed: !i.documentId }] : []);
    setChanged(waiting.length ? { source, documents: waiting } : undefined);
    return items.map(said);
  };
  const upload = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); const form = e.currentTarget, file = new FormData(form).get('file') as File;
    void act(async () => {
      let documents: NewDocumentT[];
      try { documents = readCorpus(await file.text()); } catch (x) { throw wrong(`The file could not be read. ${x instanceof SyntaxError ? 'It is not valid JSON.' : (x as Error).message}`); }
      if (new TextEncoder().encode(JSON.stringify({ source: file.name, documents })).length > MAX_REQUEST_BYTES) throw wrong('The file is too large. One import can be about 16 KB. Split it.');
      const done = await send(file.name, documents); form.reset(); return done;
    });
  };
  const items = list.data?.items ?? [];
  return <section><h2>Documents and who may read them</h2>
    <div ref={notice} tabIndex={-1} className="notice"><Problem error={error ?? list.error} /><div role="status">{!!notes.length && <ul>{notes.map(n => <li key={n}>{n}</li>)}</ul>}</div></div>
    {changed && <div className="kn-edit"><h3>Save the text from {changed.source}?</h3>{changed.documents.map(d => <div key={d.code}><p><strong>{d.code}</strong>, {d.removed ? 'follows the removed version' : 'replaces version'} {d.replaces}: {d.title}</p><p>It will be <strong>{level(d.access)}</strong>.</p><ol>{d.passages.map((p, i) => <li key={i}>{p}</li>)}</ol></div>)}
      <div className="actions wrap"><button className="primary" disabled={busy} onClick={() => act(() => send(changed.source, changed.documents.map(({ access: _, removed: __, ...d }) => d)))}>Save as new versions</button><button disabled={busy} onClick={() => { setChanged(undefined); setNotes(['The text was not saved.']); }}>Do not save</button></div></div>}
    {list.data && !items.length && <p className="empty">No documents yet. {mayManage ? 'Load a file below.' : 'A reviewer can load the first ones.'}</p>}
    {!!items.length && <div className="kn-table"><table><thead><tr><th>Document</th><th>Classification</th><th>Who may read it</th><th>Current version</th>{mayManage && <th>Access</th>}</tr></thead><tbody>
      {items.map(d => <tr key={d.id}><td>{d.code}<span className="sub">{d.title ?? 'Title hidden: your role is not on the access list'}</span></td><td data-label="Classification">{title(d.classification)}</td><td data-label="Who may read it">{ROLES.filter(r => d.readers.includes(r)).map(title).join(', ')}</td>
        <td data-label="Current version">{d.version}<span className="sub">{d.passages} passages, loaded by {d.loadedBy}, {when(d.loadedAt)}</span></td>{mayManage && <td>{d.mayRead ? <button disabled={busy} onClick={() => setEditing(d)}>Change<span className="sr"> access to {d.code}</span></button> : <span className="empty">Not yours to change</span>}</td>}</tr>)}</tbody></table></div>}
    {(before || list.data?.nextCursor) && <p className="actions after"><button disabled={!before} onClick={() => setPages(p => p.slice(0, -1))}>Previous</button> <button disabled={!list.data?.nextCursor} onClick={() => setPages(p => [...p, list.data!.nextCursor!])}>Next</button></p>}
    {editing && <Access key={`${editing.id} ${editing.revision}`} d={editing} busy={busy} close={() => setEditing(undefined)}
      save={readers => act(async () => { await api('POST', `${BASE}/documents/${editing.id}/readers`, { readers, revision: editing.revision }); return [`${editing.code} can now be read by: ${readers.map(title).join(', ')}.`]; })}
      remove={() => { if (confirm(`Remove ${editing.code}? It leaves search at once, and earlier citations of it stop opening.`)) void act(async () => { await api('POST', `${BASE}/documents/${editing.id}/remove`, { revision: editing.revision }); return [`${editing.code} was removed.`]; }); }} />}
    {mayManage && <form className="propose after" onSubmit={upload}><h3>Load documents</h3><label>JSON file, up to about 16 KB<input name="file" type="file" accept=".json,application/json" required /></label><button className="primary" disabled={busy}>Load file</button></form>}</section>;
}

function Access({ d, busy, save, remove, close }: { d: DocumentT; busy: boolean; save: (r: Role[]) => void; remove: () => void; close: () => void }) {
  const [readers, setReaders] = useState<Role[]>(d.readers), heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return <form className="kn-edit" onSubmit={e => { e.preventDefault(); save(ROLES.filter(r => readers.includes(r))); }}><h3 ref={heading} tabIndex={-1}>{d.code}: {d.title}</h3>
    <fieldset><legend>Who may read it, including earlier versions</legend>{ROLES.map(r => <label className="kn-role" key={r}><input type="checkbox" checked={readers.includes(r)} onChange={e => setReaders(e.target.checked ? [...readers, r] : readers.filter(x => x !== r))} />{title(r)}</label>)}</fieldset>
    <div className="actions wrap"><button className="primary" disabled={busy || !readers.length}>Save access list</button><button type="button" disabled={busy} onClick={close}>Cancel</button><button type="button" className="danger" disabled={busy} onClick={remove}>Remove document</button></div></form>;
}
