// The CSV reader and row rules on their own.
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCsv } from './csv.ts';
import { FIELDS, STANDARD } from './fields.ts';
import { judgeRows, unevenReference, type Outcome, type Saved } from './rules.ts';

test('CSV quotes, line endings, byte order mark and blank lines are read the same way', () => {
  const expected = [{ row: 1, fields: ['a', 'b'] }, { row: 2, fields: ['one, two', 'say "hi"'] }, { row: 3, fields: ['multi\nline', 'last'] }];
  for (const end of ['\r\n', '\n', '\r']) for (const [start, last] of [['', ''], ['\uFEFF', end]])
    assert.deepEqual(parseCsv(`${start}a,b${end}"one, two","say ""hi"""${end}"multi\nline",last${last}`), expected);
  assert.deepEqual(parseCsv('a\n\n""\nb,\n\n'), [{ row: 1, fields: ['a'] }, { row: 3, fields: [''] }, { row: 4, fields: ['b', ''] }]);
  assert.deepEqual(parseCsv(''), []);
});
test('broken quoting is refused with its row, never guessed at', () => {
  for (const text of ['a,b\n"open,b', 'a,b\nfoo"bar,baz', 'a,b\n"value"extra,x']) assert.throws(() => parseCsv(text), /Row 2 has/);
});

const good = ['NL-1', 'northline', '2026-11-02T08:00:00Z', '2026-11-02T09:00:00Z', '0', '4', 'internal', 'Printer is on fire'];
const change = (field: (typeof FIELDS)[number], value: string) => good.map((v, i) => FIELDS[i] === field ? value : v);
const judge = (rows: string[][], saved = new Map<string, Saved>()) => judgeRows(rows.map((fields, i) => ({ row: i + 2, fields })), [...FIELDS], STANDARD, 'northline', saved);
const reason = (o: Outcome | undefined) => o?.outcome === 'quarantined' ? o.reason : o?.outcome;

test('each kind of bad row gets its own reason', () => {
  const cases: [string[], string][] = [
    [good, 'accepted'], [change('reference', ' '), 'missing_reference'], [change('reference', 'nl-1'), 'invalid_value'], [change('reference', ' NL-1'), 'invalid_value'],
    [change('organization', 'harborview'), 'wrong_organization'], [change('organization', ''), 'wrong_organization'],
    [change('opened_at', '31/11/2026 9am'), 'invalid_date'], [change('opened_at', '2026-02-30T08:00:00Z'), 'invalid_date'], [change('first_assigned_at', ''), 'invalid_date'], [change('opened_at', '2026-11-02T08:00:00+01:00'), 'invalid_date'],
    [change('first_assigned_at', '2026-11-02T07:59:59Z'), 'assigned_before_opened'], [change('reassignments', '-1'), 'invalid_value'], [change('triage_minutes', '1.5'), 'invalid_value'], [change('triage_minutes', '99999'), 'invalid_value'],
    [change('classification', 'secret'), 'invalid_value'], [change('summary', '  '), 'invalid_value'], [change('summary', 'x'.repeat(1001)), 'invalid_value'], [good.slice(1), 'unclear_row'], [[...good, 'x'], 'unclear_row'],
  ];
  for (const [row, expected] of cases) assert.equal(reason(judge([row])[0]), expected, row.join());
  const [known] = judgeRows([{ row: 2, fields: [...good, 'x'] }], [...FIELDS], STANDARD, 'northline', new Map(), new Map([[2, 'NL-1']])); assert.deepEqual([reason(known), known!.reference], ['wrong_column_count', 'NL-1']);
});
test('the first valid row is kept, a repeat is ignored, a different one is quarantined', () => {
  const bad = change('opened_at', 'never'), other = change('reassignments', '3');
  assert.deepEqual(judge([bad, good, good, other, good]).map(reason), ['invalid_date', 'accepted', 'duplicate', 'conflicting_duplicate', 'duplicate']);
  const { organization: _, ...values } = Object.fromEntries(FIELDS.map((f, i) => [f, good[i]!])) as typeof STANDARD, saved = new Map([['NL-1', { id: 'saved', values }]]);
  assert.deepEqual(judge([other, good, other], saved).map(reason), ['changed_existing_case', 'duplicate', 'conflicting_duplicate']);
});
test('a message never repeats a restricted or summary value', () => {
  const secret = change('classification', 'restricted').map((v, i) => FIELDS[i] === 'opened_at' ? 'secret text' : v);
  for (const row of [secret, change('summary', 'secret text'.padEnd(1001, '!')), change('organization', 'secret text')]) assert.ok(!JSON.stringify(judge([row])).includes('secret text'));
  assert.match(JSON.stringify(judge([change('opened_at', '31/11/2026')])), /31\/11\/2026/);
  // A reference may hold free text after a wrong mapping, so a bad row shows it only when it is a valid one on an internal row of ours.
  const shown = (row: string[]) => judge([row])[0]!.reference, late = change('opened_at', 'never'), at = (f: (typeof FIELDS)[number], v: string) => late.map((x, i) => FIELDS[i] === f ? v : x);
  assert.deepEqual([shown(late), shown(at('classification', 'restricted')), shown(at('organization', 'harborview')), shown(at('reference', 'Medical note')), shown(change('classification', 'restricted'))], ['NL-1', null, null, null, 'NL-1']);
});

test('the case of a row with the wrong number of values comes from counting columns, and only if everything that can be checked fits', () => {
  const D = '2026-12-01T08:00:00Z', body = `${D},${D},1,5,restricted`, standard = FIELDS.join(','), [ref, org, ...rest] = FIELDS;
  const byName = [org, ref, ...rest].join(','), textFirst = ['summary', ...FIELDS.slice(0, 7)].join(','), noteFirst = `note,${standard}`, noteLast = `${standard},note`, refLast = ['summary', org, ...rest.slice(0, 5), ref].join(','), between = [ref, 'summary', org, ...rest.slice(0, 5)].join(','), middle = [ref, org, 'summary', ...rest.slice(0, 5)].join(',');
  const cases: [string, string, string, string | null][] = [
    ['a comma in the summary', standard, `T-1,northline,${body},Fraud, by a manager`, 'T-1'], ['several, with numbers', standard, `T-1,northline,${body},a, b,1,2,3`, 'T-1'], ['the summary is missing', standard, `T-1,northline,${body}`, 'T-1'], ['a comma too many at the end', standard, `T-1,northline,${body.replace('restricted', 'internal')},a,`, 'T-1'],
    ['the organization first', byName, `northline,T-1,${body},a, b`, 'T-1'], ['the text first', textFirst, `Fraud, by,T-1,northline,${body}`, 'T-1'], ['the reference last', refLast, `Fraud, by,northline,${body},T-1`, 'T-1'], ['a note at the end', noteLast, `T-1,northline,${body},a, b,c`, 'T-1'], ['the text in the middle', middle, `T-1,northline,a, b,${body}`, 'T-1'],
    ['a date that does not exist has the right form', standard, `T-1,northline,2026-02-30T08:00:00Z,${D},1,5,restricted,a, b`, 'T-1'],
    ['another organization', standard, `T-1,harborview,${body},a, b`, null], ['a bad date', standard, `T-1,northline,never,${D},1,5,restricted,a, b`, null], ['a label nobody knows', standard, `T-1,northline,${D},${D},1,5,secret,a, b`, null], ['bad counts', standard, `T-1,northline,${D},${D},x,5,restricted,a, b`, null], ['bad minutes', standard, `T-1,northline,${D},${D},1,x,restricted,a, b`, null],
    ['a comma in the reference', standard, `T,1,northline,${body},a`, null], ['a comma in the reference, after the organization', byName, `northline,N,L-0471,${body},a`, null], ['something before the reference', standard, `x,T-1,northline,${body},a`, null], ['cut short', standard, 'T-1,northline', null], ['one value', standard, 'T-1', null], ['no reference', byName, `northline,${body},a`, null],
    ['the text or the reference is missing', textFirst, `VPN,northline,${body}`, null], ['text on both sides', noteFirst, `T-9,T-1,northline,${body},c`, null], ['text between them', between, `T-1,a, b,northline,${body}`, null], ['a bad value after a text in the middle', middle, `T-1,northline,a, b,${body.replace(',5,', ',x,')}`, null],
    ['one date that would count as both', [ref, org, 'opened_at', 'summary', ...rest.slice(1, 5)].join(','), `T-1,northline,${D},1,5,restricted`, null],
    ['a known limit: a comma in a reference that follows the text', textFirst, `a,N,L-0471,northline,${body}`, 'L-0471']];
  for (const [what, columns, cells, expected] of cases) assert.equal(unevenReference(columns.split(','), STANDARD, 'northline')(cells.split(',')), expected, what);
  // By the mapping, not by the names in the file.
  const columns = standard.replace('reference', 'ticket').replace('summary', 'reference').split(','); assert.equal(unevenReference(columns, { ...STANDARD, reference: 'ticket', summary: 'reference' }, 'northline')(`T-1,northline,${body},T-8,T-9`.split(',')), 'T-1');
});
