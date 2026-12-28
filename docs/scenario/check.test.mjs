// Recomputes every expected total from the fixture files. reconcile.py computes the intake
// and baseline totals separately with SQL, so a mistake in either calculation shows up as a mismatch.
// Run from the repository root: node --test docs/scenario/check.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const text = name => readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8');
const expected = JSON.parse(text('expected.json')), corpus = JSON.parse(text('corpus.json'));
function csv(name) {
  const [head, ...rows] = text(name).trimEnd().split('\n').map(line =>
    [...`,${line}`.matchAll(/,(?:"((?:[^"]|"")*)"|([^,]*))/g)].map(m => m[1]?.replaceAll('""', '"') ?? m[2]));
  return rows.map(r => { assert.equal(r.length, head.length, `${name}: ${r}`); return Object.fromEntries(head.map((h, i) => [h, r[i]])); });
}
const count = (rows, key) => rows.reduce((n, r) => ({ ...n, [key(r)]: (n[key(r)] ?? 0) + 1 }), {});
const raw = csv('intake-export.csv'), labels = csv('case-labels.csv'), questions = csv('questions.csv'), changes = csv('change-requests.csv');

const kept = new Map(), quarantined = {}; let duplicates = 0;
const validDate = s => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s) && !Number.isNaN(Date.parse(s));
for (const row of raw) {
  const previous = kept.get(row.reference);
  const reason = !row.reference ? 'missing_reference' : row.organization !== 'northline' ? 'wrong_organization'
    : !validDate(row.opened_at) || !validDate(row.first_assigned_at) ? 'invalid_date'
    : row.first_assigned_at < row.opened_at ? 'assigned_before_opened'
    : previous && JSON.stringify(previous) !== JSON.stringify(row) ? 'conflicting_duplicate' : null;
  if (reason) quarantined[reason] = (quarantined[reason] ?? 0) + 1;
  else if (previous) duplicates++;
  else kept.set(row.reference, row);
}
const cases = [...kept.values()];

test('every raw intake row is accepted, ignored or quarantined', () => {
  const { rawRows, accepted, exactDuplicatesIgnored, quarantined: bad, internal, restricted } = expected.intake;
  assert.deepEqual([raw.length, cases.length, duplicates], [rawRows, accepted, exactDuplicatesIgnored]);
  assert.deepEqual(quarantined, bad);
  assert.equal(rawRows, accepted + exactDuplicatesIgnored + Object.values(bad).reduce((a, b) => a + b));
  assert.deepEqual(count(cases, c => c.classification), { internal, restricted });
});
test('the changed export differs exactly as described', () => {
  const rows = csv('intake-export-drift.csv'), now = Object.keys(rows[0]), before = Object.keys(raw[0]);
  assert.equal(rows.length, expected.drift.rows);
  assert.deepEqual(now.filter(c => !before.includes(c)).sort(), expected.drift.unknownColumns);
  assert.deepEqual(before.filter(c => !now.includes(c)), expected.drift.missingColumns);
  assert.ok(rows.every(r => !kept.has(r.reference)));
});
test('baseline measures reconcile', () => {
  const assignable = labels.filter(l => l.disposition === 'assign').map(l => kept.get(l.reference));
  const waits = cases.map(c => (Date.parse(c.first_assigned_at) - Date.parse(c.opened_at)) / 60000).sort((a, b) => a - b);
  assert.deepEqual({
    casesReassigned: cases.filter(c => Number(c.reassignments) > 0).length,
    totalReassignments: cases.reduce((n, c) => n + Number(c.reassignments), 0),
    medianMinutesToFirstAssignment: (waits[49] + waits[50]) / 2,
    totalTriageMinutes: cases.reduce((n, c) => n + Number(c.triage_minutes), 0),
    assignable: { cases: assignable.length, reassigned: assignable.filter(c => Number(c.reassignments) > 0).length, triageMinutes: assignable.reduce((n, c) => n + Number(c.triage_minutes), 0) },
  }, expected.baseline);
});
test('each accepted case has one label and restricted cases go to a person', () => {
  assert.deepEqual(labels.map(l => l.reference), cases.map(c => c.reference));
  const { assign, heldOut, ...rest } = expected.labels;
  assert.deepEqual(count(labels.filter(l => l.disposition === 'assign'), l => l.queue), assign);
  assert.deepEqual(count(labels.filter(l => l.disposition !== 'assign'), l => l.disposition), rest);
  assert.ok(labels.every(l => (l.disposition === 'assign') === (l.queue !== 'none')));
  assert.deepEqual(count(labels.filter(l => l.split === 'held_out'), l => l.disposition), heldOut);
  for (const l of labels) if (kept.get(l.reference).classification === 'restricted') assert.equal(l.disposition, 'human_review');
  assert.equal(new Set(cases.map(c => c.summary)).size, 100);
});
test('question labels agree with the document access lists', () => {
  const { heldOut, ...byKind } = expected.questions;
  assert.deepEqual(count(questions, q => q.expected), byKind);
  assert.equal(questions.filter(q => q.split === 'held_out').length, heldOut);
  assert.ok(corpus.documents.every(d => ['internal', 'restricted'].includes(d.classification)));
  for (const q of questions) {
    if (q.expected === 'abstain') { assert.equal(q.source, '', q.id); continue; }
    const [docId, fact] = q.source.split('#'), doc = corpus.documents.find(d => d.id === docId);
    assert.ok(doc?.facts[fact], q.id);
    assert.equal(doc.tenant === q.tenant && doc.audience.includes(q.role), q.expected === 'answer', q.id);
  }
});
test('change request labels follow the written procedure', () => {
  assert.deepEqual(count(changes, c => c.expected_recommendation), expected.changeRequests);
  for (const c of changes) {
    const want = c.classification === 'restricted' ? 'restricted' : c.requester_is_implementer_and_approver === 'yes' ? 'separation_of_duties'
      : c.in_freeze_window === 'yes' ? 'change_freeze' : c.rollback_plan === 'no' ? 'rollback_missing' : c.tested === 'no' ? 'test_evidence_missing' : 'complete';
    assert.equal(c.expected_reason, want, c.reference);
  }
});
test('the capacity example follows its stated assumptions', () => {
  const { assumptions: a, grossHours, netCapacityHours, cashSaving } = expected.valueExample;
  const gross = a.casesPerMonth * a.eligibleShare * (a.currentMinutesPerEligibleCase - a.reviewMinutesPerCase) / 60;
  assert.equal(Number(gross.toFixed(1)), grossHours);
  assert.equal(Number((gross - a.monthlyOperatingHours).toFixed(1)), netCapacityHours);
  const { cases: n, triageMinutes } = expected.baseline.assignable;
  assert.equal(a.currentMinutesPerEligibleCase, triageMinutes / n);
  assert.equal(a.eligibleShare, n / expected.intake.accepted);
  assert.equal(cashSaving, 0);
});
