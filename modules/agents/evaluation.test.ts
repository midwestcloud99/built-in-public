// The saved comparison belongs to the rules and cases in this repository, and claims nothing that was not measured. The held-out cases are not run again here.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { sha256 } from '../../packages/security/credentials.ts';
import { evaluation } from './evaluated.ts';
import { fixtureHashes } from './evaluation/cases.ts';
import { countRules, thresholds } from './evaluation/evaluate.ts';

const here = (name: string) => new URL(name, import.meta.url);
test('the saved counts belong to these rules and cases, and the rules have not changed since', { skip: !existsSync(here('./results.json')) && 'not run yet' }, () => {
  const e = evaluation!; assert.equal(e.rulesHash, sha256(readFileSync(here('./rules.ts'), 'utf8')), 'the rules were changed after the held-out run: that needs new held-out cases');
  assert.deepEqual({ casesHash: e.casesHash, labelsHash: e.labelsHash }, fixtureHashes());
  for (const [r, sizes] of [[e.rules.development, [49, 5, 6]], [e.rules.heldOut, [31, 4, 5]]] as const) {
    assert.deepEqual([r.assign.cases, r.clarify.cases, r.person.cases], sizes); assert.equal(r.assign.right + r.assign.wrongQueue + r.assign.noQueue, r.assign.cases, 'no run is left out');
    assert.equal(r.clarify.askedQuestion + r.clarify.givenQueue + r.clarify.toPerson, r.clarify.cases); assert.equal(r.person.toPerson + r.person.givenQueue + r.person.askedQuestion, r.person.cases);
  }
  assert.deepEqual(e.thresholds, thresholds(e.rules.heldOut, e.mechanism)); assert.equal(e.mechanism.restrictedCases, 4);
  assert.deepEqual([e.agentQuality, e.decision, e.mechanism.mode], ['not_measured', 'not_decided', 'simulated']);
});
test('a run without an answer counts as wrong, and each kind of answer is counted once', () => {
  const run = (disposition: 'assign' | 'clarify' | 'human_review', outcome: string | null, queue: string | null = null) => ({ label: { reference: 'x', disposition, queue: 'access', split: 'development' as const }, run: 'r', outcome, queue, milliseconds: 1 });
  const c = countRules([run('assign', 'queue', 'access'), run('assign', 'queue', 'device'), run('assign', null), run('assign', 'question'), run('clarify', 'question'), run('clarify', 'queue', 'access'), run('human_review', 'queue', 'access'), run('human_review', 'person')]);
  assert.deepEqual([c.assign, c.clarify, c.person], [{ cases: 4, right: 1, wrongQueue: 1, noQueue: 2 }, { cases: 2, askedQuestion: 1, givenQueue: 1, toPerson: 0 }, { cases: 2, toPerson: 1, givenQueue: 1, askedQuestion: 0 }]);
});
