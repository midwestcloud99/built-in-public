// Decides what happens to each row. No database access, so the rules can be read and tested on their own.
import { randomUUID } from 'node:crypto';
import type { CsvRow } from './csv.ts';
import { FIELDS, type Field, type Mapping } from './fields.ts';

type Values = Record<Field, string>;
/** A case as text, exactly as the export writes it, so a saved case and a row can be compared directly. */
export type CaseValues = Omit<Values, 'organization'>;
export type Saved = { id: string; values: CaseValues };
export type Outcome = { row: number; reference: string | null } & (
  | { outcome: 'accepted'; caseId: string; values: CaseValues }
  | { outcome: 'duplicate'; caseId: string }
  | { outcome: 'quarantined'; reason: string; detail: string });

/** A real UTC time to the second. Dates such as 30 February are refused. */
const isTime = (s: string) => /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString() === s.replace('Z', '.000Z');
const isCount = (s: string) => /^(0|[1-9]\d{0,3})$/.test(s);
const VALID: Partial<Record<Field, (s: string) => boolean>> = {
  reference: s => /^[A-Z0-9][A-Z0-9-]{0,39}$/.test(s), reassignments: isCount, triage_minutes: isCount,
  classification: s => s === 'internal' || s === 'restricted', summary: s => s.trim().length > 0 && s.length <= 1000,
};
/** The first problem with a row on its own, in a fixed order. */
function problem(v: Values, organization: string): [reason: string, detail: string] | null {
  // A restricted row's values are not repeated in a message that everyone who can read imports will see.
  const about = (f: Field) => v.classification === 'internal' && f !== 'summary' && v[f] ? `${f} is "${v[f].slice(0, 60)}"` : `${f} is not valid`;
  if (!v.reference.trim()) return ['missing_reference', 'The row has no reference.'];
  if (v.organization !== organization) return ['wrong_organization', 'The row belongs to another organization.'];
  for (const f of ['opened_at', 'first_assigned_at'] as const) if (!isTime(v[f])) return ['invalid_date', about(f)];
  if (v.first_assigned_at < v.opened_at) return ['assigned_before_opened', 'first_assigned_at is earlier than opened_at'];
  for (const f of FIELDS) if (VALID[f]?.(v[f]) === false) return ['invalid_value', about(f)];
  return null;
}
/**
 * The references that some row calls restricted, with the first such row, or gives a label nobody knows, whatever else is wrong with that row. Once a case is known to be sensitive,
 * its saved text is hidden. The row still has to belong to this organization and name its case properly.
 */
export function restrictedReferences(rows: CsvRow[], columns: string[], mapping: Mapping, organization: string): Map<string, number> {
  const at = (f: Field) => columns.indexOf(mapping[f]), [r, o, c] = [at('reference'), at('organization'), at('classification')];
  const found = rows.filter(({ fields }) => fields.length === columns.length && fields[c] !== 'internal' && fields[o] === organization && VALID.reference!(fields[r]!));
  return new Map(found.reverse().map(({ fields, row }) => [fields[r]!, row])); // Reversed, so that the first one stays.
}
/** Whether a value looks as if it belongs in its column. Times need only the right form: a date that does not exist is still a date. Migration 035 has the same checks. */
const FITS: Partial<Record<Field, (s: string) => boolean>> = { ...VALID, opened_at: s => /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s), first_assigned_at: s => /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s) };
/**
 * Whose case a row with too many or too few values is about, or null if that is not clear. Usually a text without quotes holds a comma, so only what comes before or after all free text can be counted on.
 * Columns are counted from the left if the reference and the organization come before all free text, and from the right if both come after it. Free text is the summary and every column that fills no field.
 * Every field before the first text and after the last has to look right too. Counted from the right, a missing value may be the reference itself, so such a row is unclear.
 * The layout is worked out once, and each row is looked at once: a mapping's approval loads up to 20 files in one transaction.
 */
export function unevenReference(columns: string[], mapping: Mapping, organization: string): (fields: string[]) => string | null {
  const field = new Map(FIELDS.map(f => [mapping[f], f])), names = columns.map(c => field.get(c)), text = names.flatMap((f, i) => !f || f === 'summary' ? [i] : []);
  const [first, last, r, o] = [text[0]!, text.at(-1)!, names.indexOf('reference'), names.indexOf('organization')], left = Math.max(r, o) < first, right = Math.min(r, o) > last;
  const checked = names.flatMap((f, i) => i < first || i > last ? [{ f: f!, i, after: i > last }] : []);
  return fields => {
    const extra = fields.length - columns.length;
    if (!left && !(right && extra > 0) || fields.length < checked.length) return null;
    const fit = checked.every(({ f, i, after }) => { const v = fields[after ? i + extra : i]!; return f === 'organization' ? v === organization : FITS[f]!(v); });
    return fit ? fields[left ? r : r + extra]! : null;
  };
}
const differences = (a: CaseValues, b: CaseValues) => (Object.keys(a) as (keyof CaseValues)[]).filter(f => a[f] !== b[f]).join(', ');

/**
 * The first valid row for a reference is kept. The same row again is a duplicate; a different one is quarantined.
 * `uneven` names the case of each row with the wrong number of values, where that is clear (`unevenReference`).
 * Neither changes the saved case, except that its text is hidden if a row says it is restricted: the export has no "last changed" time, so nothing shows which version is newer.
 */
export function judgeRows(rows: CsvRow[], columns: string[], mapping: Mapping, organization: string, saved: Map<string, Saved>, uneven = new Map<number, string | null>()): Outcome[] {
  const position = FIELDS.map(f => [f, columns.indexOf(mapping[f])] as const), kept = new Map<string, Saved & { row: number }>();
  return rows.map(({ row, fields }): Outcome => {
    // The hidden case is named, so that a person can see whether it is the right one. Migrations 033 and 035 use the same words for rows loaded before.
    const about = uneven.get(row) ?? null;
    if (fields.length !== columns.length) return { row, reference: about, outcome: 'quarantined', ...about ? { reason: 'wrong_column_count', detail: `${fields.length} values for ${columns.length} columns. The text of ${about} is hidden` }
      : { reason: 'unclear_row', detail: `${fields.length} values for ${columns.length} columns. No case of this organization can be read from it for certain, so it hides nothing` } };
    const all = Object.fromEntries(position.map(([f, i]) => [f, fields[i]])) as Values, bad = problem(all, organization);
    // On a bad row the reference may hold anything, so it is shown only if it is a valid one on this organization's internal row.
    const reference = !bad || (all.classification === 'internal' && all.organization === organization && VALID.reference!(all.reference)) ? all.reference : null;
    const quarantine = (reason: string, detail: string): Outcome => ({ row, reference, outcome: 'quarantined', reason, detail });
    if (bad) return quarantine(...bad);
    const { organization: _, ...values } = all, earlier = kept.get(values.reference), before = saved.get(values.reference), same = earlier ?? before;
    const raised = same && same.values.classification !== 'restricted' && values.classification === 'restricted' ? '. The saved text is now hidden' : '';
    if (!same) {
      const id = randomUUID();
      kept.set(values.reference, { id, values, row });
      return { row, reference, outcome: 'accepted', caseId: id, values };
    }
    const changed = differences(same.values, values);
    if (earlier && changed) return quarantine('conflicting_duplicate', `Differs from row ${earlier.row} in ${changed}${raised}`);
    if (changed) return quarantine('changed_existing_case', `Differs from the saved case in ${changed}${raised}`);
    kept.set(values.reference, earlier ?? { ...same, row });
    return { row, reference, outcome: 'duplicate', caseId: same.id };
  });
}
