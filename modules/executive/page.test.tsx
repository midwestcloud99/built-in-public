// What the page says above and about a kept decision, drawn from data without a browser.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DecisionsT, DecisionT, ReviewT } from './contract.ts';

// Node cannot load a style sheet, and the words do not need one.
register(`data:text/javascript,${encodeURIComponent("export const load = (url, context, next) => /\\.css($|\\?)/.test(url) ? { format: 'module', source: '', shortCircuit: true } : next(url, context);")}`);
const { Decided, Drawn, Since } = await import('./page.tsx');
const saved = (d: string) => JSON.parse(JSON.parse(readFileSync(new URL(`kept/shape-1-${d}.json`, import.meta.url), 'utf8')).review) as ReviewT, words = (html: string) => html.replace(/<[^>]+>/g, ' ').replaceAll('&#x27;', "'").replace(/\s+/g, ' ');
const before = { id: 'x', caseId: 'k', version: 1, decision: 'scale', reason: 'We go on.', decidedBy: 'Morgan Reyes', decidedAt: '2026-12-01T08:00:00.000Z', seen: 'h' } as DecisionsT['items'][number], shared = { can: (a: string) => a === 'investment.decide', busy: false, stopped: false, act: async () => true, today: () => {} };
const since = (over: Partial<ReviewT>, more: object = {}) => renderToStaticMarkup(<Since reply={{ review: { ...saved('scale'), ...over }, seen: 'h' }} before={before} {...shared} {...more} />);
const why = ['Changes were recorded without a valid approval: The rules: 3 of 40.'], answers = { ...saved('scale').answers, stop: { support: 'supported' as const, reasons: why } };

test('the page of a decision to go on says that the rules now ask for a stop, and why, and offers it to the sponsor', () => {
  const html = since({ mustStop: true, answers }), text = words(html); assert.match(text, /Since this decision, things have changed\. Today: the decision rules say stop\./); assert.ok(text.includes(why[0]!)); assert.match(text, /What the earlier decision was based on\s*$/, 'the kept numbers below are told apart'); assert.match(html, /<input type="radio"[^>]*value="stop"/); assert.doesNotMatch(html, /value="(scale|redesign)"/);
  const other = since({ mustStop: true, answers }, { can: () => false }); assert.ok(words(other).includes(why[0]!)); assert.doesNotMatch(other, /<input/, 'others read it and cannot decide');
  assert.match(words(since({ unreadable: true })), /the results could not be read/); assert.equal(since({}), '', 'nothing to add while the rules do not ask for a stop');
});

const file = (name: string) => JSON.parse(readFileSync(new URL(`kept/${name}.json`, import.meta.url), 'utf8')) as { decision: 'stop'; seen: string; review: string };
const page = (over: Partial<DecisionT> = {}, name = 'shape-1-stop') => { const f = file(name); return renderToStaticMarkup(<Decided d={{ ...before, decision: f.decision, seen: f.seen, initiativeTitle: 'Assisted triage', kept: f.review, intact: true, current: true, ...over }} today={null} draw={() => 'DRAWN'} />); };
test('a kept review is drawn if it can be, and otherwise listed with the true reason, never a blank page', () => {
  const drawn = words(page()); assert.match(drawn, /DRAWN/); assert.doesNotMatch(drawn, /Another version|could not be drawn|does not match/);
  const old = words(page({ current: false }, 'v1-stop')); assert.match(old, /Another version of the platform wrote it/); assert.doesNotMatch(old, /DRAWN|does not match/);
  const changed = words(page({ intact: false })); assert.match(changed, /no longer has the hash/); assert.match(changed, /because its hash does not match/); assert.doesNotMatch(changed, /DRAWN|Another version/, 'the hash alone says nothing about who wrote it');
  assert.match(words(page({ kept: '{"case":{}}' })), /Morgan Reyes decided/); for (const kept of ['{}', 'not JSON', 'null']) { const text = words(page({ kept })); assert.match(text, /could not be drawn as a page/, kept); assert.match(text, /Morgan Reyes decided: stop\. We go on\./, kept); assert.doesNotMatch(text, /DRAWN|Another version/, kept); }
  // A failure in the drawing itself: React asks this class what to show instead.
  const d = new Drawn({ children: 'DRAWN', instead: 'LISTED' }); assert.equal(d.render(), 'DRAWN'); d.state = Drawn.getDerivedStateFromError(); assert.equal(d.render(), 'LISTED');
});
test('the exact text is there too, also where a list cannot show it', () => {
  const kept = '{"n":12345678901234567890.10,"a":1,"a":2,"10":"x","9":"y"}'; for (const over of [{ kept }, { kept, current: false }]) assert.ok(page(over).replaceAll('&quot;', '"').includes(`<pre class="exec-raw">${kept}</pre>`)); assert.ok(page().includes('exec-raw'), 'next to the drawn page as well');
});
