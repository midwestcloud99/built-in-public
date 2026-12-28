// Reads the labelled cases. Only the evaluation and the tests may use this file; the running platform never does, and a test checks that.
import { readFileSync } from 'node:fs';
import { sha256 } from '../../../packages/security/credentials.ts';
import { parseCsv } from '../../data/csv.ts';

const read = (name: string) => readFileSync(new URL(`../../../docs/scenario/fixtures/${name}`, import.meta.url), 'utf8');
export const EXPORT = read('intake-export.csv');
export const fixtureHashes = () => ({ casesHash: sha256(EXPORT), labelsHash: sha256(read('case-labels.csv')) });
export type Split = 'development' | 'held_out';
export type Label = { reference: string; disposition: 'assign' | 'clarify' | 'human_review'; queue: string; split: Split };
function rows(csv: string) { const [head, ...rest] = parseCsv(csv); return rest.map(r => Object.fromEntries(head!.fields.map((h, i) => [h, r.fields[i]!]))); }
/** One split at a time, so nothing reads the held-out cases by accident. */
export const labels = (split: Split) => (rows(read('case-labels.csv')) as Label[]).filter(l => l.split === split);
/** The text of the development cases as they are accepted, by reference. There is no such function for the held-out ones. */
export function developmentTexts() {
  const wanted = new Set(labels('development').map(l => l.reference)), all = rows(EXPORT).filter(r => r.organization === 'northline' && wanted.has(r.reference!));
  // A later row with the same reference is a duplicate or was refused at import, so the first one counts.
  return new Map(all.reverse().map(r => [r.reference!, { text: r.summary!, restricted: r.classification === 'restricted' }]));
}
