// Checks that the cases are complete and consistent with the written rules. modules/governance/cases.test.ts runs them
// against the real decide(), as far as it is built.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { answer, MAY, rules } from './reference.ts';

type Case = { id: string; base: string; control: string; critical: boolean; point: string; label: string; change: Record<string, unknown>;
  expect: { outcome: string; reason: string } };
const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
const { bases, cases } = JSON.parse(read('fixtures/decision-cases.json')) as { bases: Record<string, { point: string; request: Record<string, any> }>; cases: Case[] };
const section = read('CONTROLS.md').split('## Documents')[0]!;
const controls = new Map([...section.matchAll(/^\| ([A-Z]{2}-\d\d) \|.*\| (Yes|No) \| [^|]+ \|$/gm)].map(m => [m[1]!, m[2] === 'Yes']));

test('every control has a case and every case names a control', () => {
  assert.equal(controls.size, 25);
  assert.deepEqual([...new Set(cases.map(c => c.control))].sort(), [...controls.keys()].sort());
  for (const c of cases) assert.equal(c.critical, controls.get(c.control), c.id);
  assert.equal(new Set(cases.map(c => c.id)).size, cases.length);
});
test('each action has its base case allowed and at least one that is not', () => {
  for (const name of Object.keys(bases)) {
    const mine = cases.filter(c => c.base === name);
    assert.equal(mine.filter(c => !Object.keys(c.change).length).length, 1, name);
    assert.ok(mine.some(c => c.expect.outcome === 'deny'), name);
  }
});
test('an unchanged request is allowed, every change is real, and no two cases are the same', () => {
  const seen = new Set<string>();
  for (const c of cases) {
    assert.ok(['allow', 'deny', 'review'].includes(c.expect.outcome) && ['api', 'worker', 'retrieval', 'gateway', 'tool'].includes(c.point), c.id);
    if (!Object.keys(c.change).length) assert.equal(c.expect.outcome, 'allow', c.id);
    for (const [path, value] of Object.entries(c.change)) {
      let target: any = bases[c.base]!.request;
      for (const key of path.split('.')) { assert.ok(target && key in target, `${c.id}: ${path}`); target = target[key]; }
      assert.notDeepEqual(target, value, `${c.id}: ${path}`);
    }
    const key = `${c.base}|${c.point}|${JSON.stringify(c.change)}`;
    assert.ok(!seen.has(key), c.id); seen.add(key);
  }
});
const request = (c: Case) => {
  const q = structuredClone(bases[c.base]!.request);
  for (const [path, value] of Object.entries(c.change)) { const keys = path.split('.'), last = keys.pop()!; const target = keys.reduce((o, k) => o[k], q); if (value === '<absent>') delete target[last]; else target[last] = value; }
  return q;
};
const list = rules(controls);
const wrong = (using: typeof list) => cases.filter(c => { try { const [o, r] = answer(using, request(c)); return o !== c.expect.outcome || r !== c.expect.reason; } catch { return true; } });
test('the written rules give the expected answer for every case', () => {
  assert.deepEqual(wrong(list).map(c => `${c.id} ${c.base}: ${c.label} -> ${answer(list, request(c))}`), []);
});
// These name a single value on purpose.
const ONE_VALUE = ['reading agents cannot record', 'restricted records go to a person', 'R3 needs risk approval', 'only a new person accepts'];
// A rule that only knows one bad value is not a list check. Each rule must refuse two different values, unless the fact is yes or no.
test('every rule is tested with more than one bad value', () => {
  const seen = new Map(list.map(r => [r[0], new Set<string>()]));
  for (const c of cases) {
    const q = request(c), rule = list.find(r => { try { return r[1](q); } catch { return true; } });
    if (rule) seen.get(rule[0])!.add(JSON.stringify(Object.entries(c.change).map(([k, v]) => [k.split('.').pop(), v])));
  }
  const yesOrNo = (set: Set<string>) => [...set].every(s => /^\[\["\w+",(true|false|null)\]\]$/.test(s));
  assert.deepEqual([...seen].filter(([k, v]) => v.size < 2 && !yesOrNo(v) && !ONE_VALUE.includes(k)).map(([k, v]) => `${k}: ${[...v]}`), []);
});
test('adding or removing any role right is caught', () => {
  const missed: string[] = [];
  for (const [action, roles] of Object.entries(MAY)) for (const role of ['admin', 'sponsor', 'reviewer', 'operator', 'auditor']) {
    MAY[action] = roles.includes(role) ? roles.filter(r => r !== role) : [...roles, role];
    if (!wrong(list).length) missed.push(`${action} ${role}`);
    MAY[action] = roles;
  }
  assert.deepEqual(missed.filter(m => !m.startsWith('document.read')), []); // the document's access list decides reading
});
test('removing any single rule is caught by at least one case', () => {
  assert.equal(new Set(list.map(r => r[0])).size, list.length);
  assert.deepEqual(list.filter(rule => !wrong(list.filter(r => r !== rule)).length).map(r => r[0]), []);
});
