// The words people read instead of names from the code.
import assert from 'node:assert/strict';
import test from 'node:test';
import { TASK_NAMES } from '../apps/web/src/ui.tsx';
import { labelsOf, useless } from '../modules/governance/approvals.tsx';
import { MODULES } from '../modules/registry.ts';
import { collectTasks } from '../packages/module-kit/index.ts';

test('every task has a name of its own in words', () => {
  assert.deepEqual(Object.keys(TASK_NAMES).sort(), [...collectTasks(MODULES).keys()].sort());
  assert.equal(new Set(Object.values(TASK_NAMES)).size, Object.keys(TASK_NAMES).length);
});
test('the fields of a change get labels, but never the same one twice', () => {
  assert.deepEqual(labelsOf(['queue', 'reference', 'first_assigned_at', 'caseId']), ['Queue', 'Reference', 'First assigned at', 'Case id']);
  assert.deepEqual(labelsOf(['case_id', 'caseId', 'queue']), ['case_id', 'caseId', 'queue']); assert.deepEqual(labelsOf(['_', 'queue']), ['_', 'queue']);
  assert.deepEqual(labelsOf(['que\u200bue']), ['Que[U+200B]ue']);
});
test('a card says when approving would change nothing', () => {
  assert.equal(useless({ status: 'waiting' }), null); assert.equal(useless({ status: 'waiting', missingModels: [] }), null);
  assert.equal(useless({ status: 'waiting', missingModels: ['a.b.1'] }), "The agent's model a.b.1 is withdrawn or not approved for it, so approving this changes nothing.");
  assert.equal(useless({ status: 'approved', missingModels: ['a.b.1', 'c.d.2'] }), "The agent's models a.b.1 and c.d.2 are withdrawn or not approved for it, so this changes nothing.");
});
