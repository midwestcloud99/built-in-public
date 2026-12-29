import assert from 'node:assert/strict';
import test from 'node:test';
import { PROFILES } from '../apps/web/src/profiles.ts';
import { MARKET_OPERATING, MARKETS, portfolio } from './markets.ts';
import { exportOf, documentsOf } from './market-data.ts';

test('each fictional company has independent financial and operating assumptions', () => {
  const totals = PROFILES.map(p => portfolio(p).filter(r => r.stage !== 'Proposed' && r.stage !== 'Stopped').reduce((sum, r) => sum + r.cost, 0));
  assert.deepEqual(totals, [412, 738, 326, 515]);
  assert.equal(new Set(MARKETS.map(m => m.id)).size, 4);
  assert.equal(new Set(PROFILES.map(p => MARKET_OPERATING[p.id]!.monthlyBudgetDollars)).size, 4);
  for (const p of PROFILES) {
    const rows = portfolio(p).filter(r => r.stage !== 'Stopped');
    assert.equal(rows.length, 5);
    for (const row of rows) {
      assert.ok(row.cost > 0 && row.months! > 0 && row.start! < row.target!);
      assert.equal(row.benefit, row.cost * 12 / row.months!);
      assert.equal(row.basis, 'Forecast');
    }
  }
});

test('work exports differ in volumes, assignments and triage time', () => {
  const now = new Date('2026-12-29T12:00:00Z');
  const exported = PROFILES.map(p => {
    const lines = exportOf(p.id, now).csv.trimEnd().split('\n').slice(1);
    // Two duplicate rows and two malformed rows are appended after the work.
    const valid = lines.slice(0, -4).map(row => row.split(','));
    assert.equal(valid.length, MARKET_OPERATING[p.id]!.workCount + 3);
    assert.ok(valid.every(row => row[1] === p.id));
    assert.equal(documentsOf(p.id).length, 4);
    const assignment = valid.map(r => (Date.parse(r[3]!) - Date.parse(r[2]!)) / 60000);
    return { count: valid.length, meanWait: assignment.reduce((a, n) => a + n, 0) / valid.length, meanTriage: valid.reduce((a, r) => a + Number(r[5]), 0) / valid.length };
  });
  for (const k of ['count', 'meanWait', 'meanTriage'] as const) assert.equal(new Set(exported.map(r => r[k])).size, 4);
});
