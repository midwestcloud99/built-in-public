// What the record matcher rests its recommendation on, in plain code: no database and no model, so it can be computed again and checked. The pages use it too.
// Every value is a number, a yes or no, or one of three words. Nothing here repeats what a row holds.
import { compare, type Clean } from '../data/matching.ts';
import { MATCH } from './answers.ts';
import type { EvidenceT } from './contract.ts';

export type Recommendation = 'same' | 'different' | 'unsure';
type Row = Clean & { source: string };
const both = (a: string | null, b: string | null, same: boolean) => !a || !b ? 'missing' as const : same ? 'same' as const : 'different' as const;

/** `inLeft` and `inRight` are all rows of the two records, the pair itself included. */
export function evidenceOf(left: Row, right: Row, inLeft: readonly Row[], inRight: readonly Row[]): EvidenceT {
  const v = compare(left, right), linked = { email: false, phone: false };
  // Another row of either record that shares an email or a phone with a row of the other one ties the two records together, whatever this pair says.
  for (const a of inLeft) for (const b of inRight) { if (a === left && b === right) continue; const r = compare(a, b).reasons; linked.email ||= r.email; linked.phone ||= r.phone; }
  return { score: v.score, name: v.reasons.name,
    fields: { name: left.nameKey === right.nameKey ? 'same' : 'different', email: both(left.email, right.email, v.reasons.email), phone: both(left.phone, right.phone, v.reasons.phone), postcode: v.reasons.postcode === 'unknown' ? 'missing' : v.reasons.postcode },
    linked, sameSource: left.source === right.source, rows: { left: inLeft.length, right: inRight.length } };
}
/**
 * The same party: another row ties the two records together, or the rules' score is high, the postcode is the same and nothing that both rows give differs.
 * Different parties: two of email, phone and postcode differ, or one differs and both rows come from the same system, which holds a party once.
 * Anything else is left to the person without a lean.
 */
export function recommend(e: EvidenceT): Recommendation {
  const differ = [e.fields.email, e.fields.phone, e.fields.postcode].filter(f => f === 'different').length;
  if (e.linked.email || e.linked.phone) return 'same';
  if (differ >= 2 || (differ >= 1 && e.sameSource)) return 'different';
  return !differ && e.fields.postcode === 'same' && e.score >= MATCH.sameScore ? 'same' : 'unsure';
}
const pct = (x: number) => `${Math.round(x * 100)}%`;
/** The evidence as lines to read, in a fixed order. */
export function evidenceLines(e: EvidenceT): string[] {
  const said = (what: string, f: 'same' | 'different' | 'missing') => f === 'same' ? `The same ${what}` : f === 'different' ? `Both give ${what === 'email' ? 'an' : 'a'} ${what}, and they differ` : `No ${what} to compare`;
  return [e.fields.name === 'same' ? 'The names are the same once cleaned' : `Names ${pct(e.name)} alike`, said('postcode', e.fields.postcode), said('email', e.fields.email), said('phone', e.fields.phone),
    ...(e.linked.email ? ['Another row of these records has the same email'] : []), ...(e.linked.phone ? ['Another row of these records has the same phone'] : []),
    ...(e.sameSource ? ['Both rows come from the same system, under two IDs'] : []), `Score by the matching rules: ${pct(e.score)}`];
}
