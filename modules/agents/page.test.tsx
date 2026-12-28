// What the page says about a run, drawn from data without a browser.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { NOTES } from './answers.ts';
import type { TriageDetailT } from './contract.ts';
import { evaluation } from './evaluated.ts';

// Node cannot load a style sheet, and the words do not need one.
register(`data:text/javascript,${encodeURIComponent("export const load = (url, context, next) => /\\.css($|\\?)/.test(url) ? { format: 'module', source: '', shortCircuit: true } : next(url, context);")}`);
const { AgentChoice, RunView } = await import('./page.tsx');
const at = '2026-12-01T08:00:00.000Z', run = { id: '00000000-0000-4000-8000-000000000001', method: 'agent', agent: null, reference: 'T-1', caseId: null, startedBy: 'Casey Lin', createdAt: at, answer: null, case: null, rules: null, tools: [], procedures: [], withheld: 0, calls: [], budgetMicros: null, approval: null, missingModels: [], receipt: null, refusals: [] };
const says = (over: object) => renderToStaticMarkup(<RunView d={{ ...run, ...over } as unknown as TriageDetailT} mayDecide={false} close={() => {}} />).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('a run refused at the start says so, and never that it is working', () => {
  const text = says({ status: 'denied', reasonCode: 'platform_stopped' });
  assert.match(text, /Refused at the start: .+ The case was not read and nothing was done\./); assert.ok(!/Working\.|No answer yet|Not asked for yet|Waiting/.test(text), text);
  assert.match(says({ status: 'running', reasonCode: null }), /Working\./);
});
test('a question is labelled as written by the model, or as the fixed one of the rules', () => {
  const question = { outcome: 'question', queue: null, question: 'Which printer is it?', reason: null, hidden: false };
  const text = says({ status: 'completed', reasonCode: null, answer: question, rules: { ...question, question: 'Which program is it?', matched: null }, calls: [{ attempt: 1, status: 'answered', mode: 'simulated', model: 'm', reason: null, milliseconds: 1, countedMicros: 1, actualMicros: 1, inputTokens: 1, outputTokens: 1, fallbackFor: null }] });
  assert.match(text, /Written by the model, and not checked by a person: +Which printer is it\? +It was sent to nobody, and a password or code must never be written in a ticket\./); assert.equal(text.split('sent to nobody').length, 2, 'only beside the question of the model'); assert.match(text, /The rules always ask this: +Which program is it\?/);
});
test('the notes beside the counts belong to measures that were saved, and give the saved numbers', () => {
  assert.deepEqual(Object.keys(NOTES).filter(n => !evaluation!.thresholds.some(t => t.measure === n)), []);
  assert.deepEqual(evaluation!.rules.heldOut.person, { cases: 5, toPerson: 1, givenQueue: 2, askedQuestion: 2 });
});
test('a waiting approval says that it is useless once a model of its agent is withdrawn', () => {
  const approval = (status: string) => ({ id: run.id, status, queue: 'access', requestedAt: at, expiresAt: at, approver: null, decidedAt: null, voidReason: null }), on = (status: string, missingModels: string[]) => says({ status: 'waiting', reasonCode: null, approval: approval(status), missingModels });
  assert.match(on('waiting', ['a.b.1']), /Approving this changes nothing any more\. The agent&#x27;s model a\.b\.1 is withdrawn or not approved for it\. The run ends without a change once someone decides/);
  assert.ok(!/changes nothing any more/.test(on('waiting', []) + on('used', ['a.b.1'])));
});
test('the form marks an agent that cannot run, and says why', () => {
  const agent = (name: string, models: string[], missingModels: string[]) => ({ versionId: name, name, version: 1, riskTier: 'R2', models, missingModels, budgetMicros: 1 });
  const html = renderToStaticMarkup(<AgentChoice agents={[agent('ready', ['m.1'], []), agent('stuck', ['m.1', 'm.2'], ['m.2']), agent('empty', [], [])]} />), text = html.replace(/<[^>]+>/g, '');
  assert.deepEqual([...html.matchAll(/<option value="(\w*)"( disabled="")?/g)].map(m => [m[1], !!m[2]]), [['ready', false], ['stuck', true], ['empty', true], ['', false]]);
  assert.match(text, /stuck, version 1, cannot run: m\.2 is withdrawn or not approved for it\./); assert.match(text, /empty, version 1, cannot run: it names no model\./); assert.ok(!/ready, version 1, cannot run/.test(text));
});
