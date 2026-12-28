// Record matching in plain code: how a party row is cleaned, and how alike two cleaned rows are. No database and no model,
// so every answer can be computed again and explained. The portal page reads the thresholds from here too.
export const PARTY_FIELDS = ['external_id', 'name', 'email', 'phone', 'postcode', 'classification'] as const;
export type PartyField = (typeof PARTY_FIELDS)[number];
/** A file must name these. The others may be missing: then no row has them, and every row counts as internal. */
export const PARTY_REQUIRED: readonly PartyField[] = ['external_id', 'name'];
/** At or above MERGE two rows become one record without a person. From ASK up to MERGE a person decides. Below ASK they stay apart. */
export const MERGE = 0.92, ASK = 0.7;
/** The name counts four times as much as the postcode. */
export const NAME_WEIGHT = 0.8, POSTCODE_WEIGHT = 0.2;

/** Legal forms say nothing about who a party is. */
const LEGAL = new Set(['inc', 'incorporated', 'ltd', 'limited', 'llc', 'llp', 'lp', 'plc', 'gmbh', 'ag', 'sa', 'sarl', 'srl', 'bv', 'nv', 'kg', 'oy', 'ab', 'as', 'sro', 'pllc', 'co', 'corp', 'corporation', 'company', 'pty']);
/** The name as it is compared: without accents, case, punctuation and legal forms. "Altmann Feinmechanik GmbH" and "ALTMANN FEINMECHANIK, G.m.b.H." give the same key. */
export function nameKey(name: string): string {
  const words = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, ' and ').replace(/(?<=\p{L})\.(?=\p{L})/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
  const kept = words.filter(w => !LEGAL.has(w));
  return (kept.length ? kept : words).join(' ');
}
export const cleanEmail = (s: string) => s.trim().toLowerCase();
/** Digits only, without the 00 that some systems write for +. */
export const cleanPhone = (s: string) => s.replace(/\D/g, '').replace(/^00/, '');
export const cleanPostcode = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
/** The last ten digits: a number with and without its country code is the same number. */
const phoneKey = (digits: string) => digits.slice(-10);
const samePostcode = (a: string, b: string) => a === b || (/^\d{5}/.test(a) && /^\d{5}/.test(b) && a.slice(0, 5) === b.slice(0, 5));

export type Clean = { externalId: string; name: string; nameKey: string; email: string | null; phone: string | null; postcode: string | null; classification: 'internal' | 'restricted' };
/** `sensitive`: the row cannot be used, but it does not call its record internal. A record already saved under `externalId` is then restricted. */
export type Judged = { ok: Clean } | { reason: string; externalId: string | null; sensitive: boolean };
/** One row on its own: cleaned, or the first reason it cannot be read. The reason is a code and never repeats the row's values. */
export function judgeParty(columns: readonly string[], fields: readonly string[]): Judged {
  if (fields.length !== columns.length) return { reason: 'wrong_column_count', externalId: null, sensitive: false };
  const at = (f: PartyField) => { const i = columns.indexOf(f); return i < 0 ? '' : fields[i]!.trim(); }, labelled = columns.includes('classification');
  const externalId = at('external_id'), name = at('name').replace(/\s+/g, ' '), email = cleanEmail(at('email')), phone = cleanPhone(at('phone')), postcode = cleanPostcode(at('postcode')), label = labelled ? at('classification') : 'internal';
  const known = externalId && externalId.length <= 60 ? externalId : null, refused = (reason: string): Judged => ({ reason, externalId: known, sensitive: label !== 'internal' });
  if (!known) return refused(externalId ? 'invalid_external_id' : 'missing_external_id');
  if (label !== 'internal' && label !== 'restricted') return refused('invalid_classification');
  if (!name || !nameKey(name)) return refused('missing_name');
  if (name.length > 200) return refused('invalid_name');
  if (email && !/^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(email)) return refused('invalid_email');
  if (at('phone') && (phone.length < 7 || phone.length > 15)) return refused('invalid_phone');
  if (postcode && (postcode.length < 2 || postcode.length > 10)) return refused('invalid_postcode');
  return { ok: { externalId, name, nameKey: nameKey(name), email: email || null, phone: phone || null, postcode: postcode || null, classification: label } };
}
/** Whether a row says again what is already saved for its record. */
export const sameParty = (a: Clean, b: Clean) => a.name === b.name && a.email === b.email && a.phone === b.phone && a.postcode === b.postcode && a.classification === b.classification;

/** Groups of three letters, word by word, as PostgreSQL's pg_trgm takes them: so the order of the words does not matter, and a short word counts for less than a long one. */
function trigrams(key: string): Set<string> {
  const found = new Set<string>();
  for (const word of key.split(' ').filter(Boolean)) { const padded = `  ${word} `; for (let i = 0; i + 3 <= padded.length; i++) found.add(padded.slice(i, i + 3)); }
  return found;
}
/** The groups of name keys already taken. Whoever compares many rows makes one and passes it along, and it ends with that work: nothing is kept here. */
export type Grams = Map<string, Set<string>>;
/** From 0 to 1: the share of all their groups of three letters that two name keys have in common. */
export function nameSimilarity(a: string, b: string, seen?: Grams): number {
  const of = (key: string) => { let g = seen?.get(key); if (!g) { g = trigrams(key); seen?.set(key, g); } return g; };
  const x = of(a), y = of(b); if (!x.size || !y.size) return 0;
  let shared = 0; for (const g of x) if (y.has(g)) shared++;
  return shared / (x.size + y.size - shared);
}
export type Rule = 'exact_email' | 'exact_phone' | 'name_postcode';
/** Numbers and yes or no only, so the reasons can be shown and recorded for a restricted row too. */
export type Reasons = { email: boolean; phone: boolean; name: number; postcode: 'same' | 'different' | 'unknown' };
export type Verdict = { rule: Rule; score: number; decision: 'merge' | 'ask' | 'apart'; reasons: Reasons };
const round = (x: number) => Math.round(x * 1000) / 1000;
/** Whether two rows are the same party. The same email or the same phone settles it. Otherwise the score is the likeness of the names, raised or lowered by the postcode: an unknown postcode counts as half. */
export function compare(a: Clean, b: Clean, seen?: Grams): Verdict {
  const email = !!a.email && a.email === b.email, phone = !!a.phone && !!b.phone && phoneKey(a.phone) === phoneKey(b.phone), name = round(nameSimilarity(a.nameKey, b.nameKey, seen));
  const postcode = !a.postcode || !b.postcode ? 'unknown' : samePostcode(a.postcode, b.postcode) ? 'same' : 'different', reasons: Reasons = { email, phone, name, postcode };
  if (email || phone) return { rule: email ? 'exact_email' : 'exact_phone', score: 1, decision: 'merge', reasons };
  const score = round(name * NAME_WEIGHT + (postcode === 'same' ? 1 : postcode === 'unknown' ? 0.5 : 0) * POSTCODE_WEIGHT);
  return { rule: 'name_postcode', score, decision: score >= MERGE ? 'merge' : score >= ASK ? 'ask' : 'apart', reasons };
}
