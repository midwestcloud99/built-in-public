// Reads a corpus file such as docs/scenario/fixtures/corpus.json into the shape the import route accepts. Used by the page and the tests.
import type { Role } from '../../packages/contracts/index.ts';
import type { NewDocumentT } from './contract.ts';

type FileDocument = { id: string; tenant: string; audience: Role[]; classification: NewDocumentT['classification']; title: string; facts: Record<string, string> };
/** One passage per numbered fact, word for word. Nothing is added, so a document says exactly what its file says. */
export function readCorpus(json: string): NewDocumentT[] {
  const documents = (JSON.parse(json) as { documents?: FileDocument[] }).documents;
  if (!Array.isArray(documents) || !documents.length) throw Error('The file has no documents.');
  return documents.map(d => {
    const numbers = Object.keys(d.facts ?? {}).map(Number).sort((a, b) => a - b);
    if (!numbers.length || numbers.some((n, i) => n !== i + 1)) throw Error(`The facts of ${d.id} must be numbered from 1 without gaps.`);
    return { code: d.id, organization: d.tenant, title: d.title, classification: d.classification, readers: d.audience, passages: numbers.map(n => d.facts[n]!) };
  });
}
