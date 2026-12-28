// Shows any saved text of JSON: every field with its name in plain words, and the text itself. It knows no field, so it still works for reviews that were kept long ago.
import type { ReactNode } from 'react';

const words = (key: string) => { const w = key.replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' ').toLowerCase(); return w[0] ? w[0].toUpperCase() + w.slice(1) : '(no name)'; };
const isList = (v: unknown): v is object => typeof v === 'object' && v !== null;
/** What stands for one entry of a list, if it says so itself. */
const nameOf = (v: unknown) => { if (!isList(v)) return null; for (const k of ['name', 'title', 'label', 'text', 'fileName']) { const s = (v as Record<string, unknown>)[k]; if (typeof s === 'string') return s; } return null; };
function Value({ v, deep }: { v: unknown; deep: number }): ReactNode {
  if (v === null) return <span className="exec-saved-name">null</span>;
  if (!isList(v)) return typeof v === 'string' && v === '' ? <span className="exec-saved-name">empty text</span> : String(v);
  const entries = Object.entries(v); if (!entries.length) return <span className="exec-saved-name">empty</span>;
  return <ul className="exec-saved">{entries.map(([key, x], i) => { const name = Array.isArray(v) ? nameOf(x) ?? `${i + 1}` : words(key);
    return <li key={key}>{isList(x) && Object.keys(x).length ? <details open={deep < 1}><summary>{name}</summary><Value v={x} deep={deep + 1} /></details> : <><span className="exec-saved-name">{name}{Array.isArray(v) && !isList(x) ? '. ' : ': '}</span><Value v={x} deep={deep + 1} /></>}</li>; })}</ul>;
}
export function Plain({ text }: { text: string }) {
  let value: unknown; try { value = JSON.parse(text); } catch { return <pre className="exec-raw">{text}</pre>; }
  return <Value v={value} deep={0} />;
}
/** The list is easier to read. The text is exact: a list cannot show a name that is there twice, all digits of a very long number, or the order of names that are numbers. */
export const Saved = ({ text }: { text: string }) => <><Plain text={text} /><details><summary>The exact text, to the last character</summary><pre className="exec-raw">{text}</pre></details></>;
