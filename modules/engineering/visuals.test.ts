// The pictures are drawn from a record, so what the record says must be in them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReleaseDetailT } from './contract.ts';
import { ReleasePath } from './visuals.tsx';

test('the path of a release shows how many tests were skipped', () => {
  const path = (skipped: number) => renderToStaticMarkup(createElement(ReleasePath, { r: { status: 'proposed', author: 'A', createdAt: '2026-12-25T10:00:00Z', evidence: [{ id: '1', kind: 'tests', outcome: 'passed', passed: 10, failed: 0, skipped, reportedBy: 'B', current: true }] } as unknown as ReleaseDetailT }));
  assert.match(path(200), /Tests: passed, 10 of 10 that ran, 200 skipped, says B/); assert.doesNotMatch(path(0), /skipped/);
});
