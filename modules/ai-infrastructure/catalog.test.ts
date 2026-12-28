// The model catalog and the budget, through the real API on a private database.
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { NORTHLINE } from '../../fixtures/seed.ts';
import { openTestApi } from '../../tests/support.ts';
import type { ModelT } from './contract.ts';

const A = '/modules/ai-infrastructure', id = (role: string) => NORTHLINE.users.find(u => u.role === role)!.id;
let t: Awaited<ReturnType<typeof openTestApi>>, cookies: Record<string, string>, n = 0;
const MODEL = { provider: 'simulated-a', name: 'sim-answers', location: 'hosted', maxClassification: 'internal', maxInputTokens: 2000, maxOutputTokens: 100, timeoutMs: 400, inputPrice: 3, outputPrice: 15, fallbackId: null };
const propose = (over: object = {}, by = 'operator') => t.call(cookies[by]!, 'POST', `${A}/models`, { ...MODEL, version: `v${++n}`, ...over });
const act = (what: string, model: string, by: string) => t.call(cookies[by]!, 'POST', `${A}/models/${model}/${what}`);
const answer = (r: { status: number; reason?: string }) => [r.status, r.reason];
const decisions = async (r: { correlationId: unknown }) => (await t.owner.query("SELECT action || ' ' || outcome || ' ' || reason_code AS d FROM policy_decision WHERE correlation_id=$1", [r.correlationId])).rows.map(x => x.d);
const role = (who: string, to: string) => t.owner.query('UPDATE membership SET role=$2 WHERE user_id=$1', [id(who), to]);
before(async () => { t = await openTestApi(); cookies = Object.fromEntries(await Promise.all(['admin', 'sponsor', 'reviewer', 'operator', 'auditor'].map(async r => [r, await t.as(r)]))); });
after(async () => { await t?.close(); });

test('a model needs a proposer and a different approver, and each answer is recorded once', async () => {
  const made = await propose(), m = made.body as ModelT; assert.deepEqual([made.status, m.status, m.mode, m.proposedBy], [201, 'proposed', 'simulated', 'Casey Lin']); assert.deepEqual(await decisions(made), ['model.propose allow permitted']);
  for (const by of ['admin', 'sponsor', 'operator', 'auditor']) assert.deepEqual(answer(await act('approve', m.id, by)), [403, 'role_not_permitted'], by);
  // Becoming a reviewer does not let the proposer approve it.
  await role('operator', 'reviewer'); const self = await act('approve', m.id, 'operator'); assert.equal(self.status, 401, 'a new role ends the session');
  const again = (await t.login('operator@northline.example')).cookie, own = await t.call(again, 'POST', `${A}/models/${m.id}/approve`); assert.deepEqual(answer(own), [403, 'separation_of_duties']); assert.deepEqual(await decisions(own), ['model.approve deny separation_of_duties']);
  await role('operator', 'operator'); cookies.operator = await t.as('operator');
  const approved = await act('approve', m.id, 'reviewer'); assert.deepEqual([approved.status, approved.body.status, approved.body.approvedBy], [200, 'approved', 'Jordan Blake']);
  const twice = await act('approve', m.id, 'reviewer'); assert.deepEqual(answer(twice), [409, 'not_awaiting_decision']); assert.deepEqual(await decisions(twice), ['model.approve deny not_awaiting_decision']);
  assert.deepEqual((await t.owner.query("SELECT envelope->>'type' AS t FROM event WHERE envelope->'data'->>'modelId'=$1 ORDER BY seq", [m.id])).rows.map(r => r.t), ['model.proposed', 'model.approved']);
  await assert.rejects(t.owner.query('UPDATE ai_model SET approved_by=proposed_by WHERE id=$1', [m.id]), /check/, 'the database refuses it too');
});

test('withdrawing is final for that entry, and a second approval of the same name and version is refused', async () => {
  const one = (await propose({ version: 'same' })).body.id, two = (await propose({ version: 'same', inputPrice: 9 })).body.id; assert.equal((await act('approve', one, 'reviewer')).status, 200);
  const second = await act('approve', two, 'reviewer'); assert.deepEqual(answer(second), [409, 'already_listed']); assert.deepEqual(await decisions(second), ['model.approve deny already_listed']);
  for (const by of ['sponsor', 'operator', 'auditor']) assert.deepEqual(answer(await act('withdraw', one, by)), [403, 'role_not_permitted'], by);
  assert.equal((await act('withdraw', one, 'reviewer')).body.status, 'withdrawn'); assert.deepEqual(answer(await act('approve', one, 'reviewer')), [409, 'not_awaiting_decision']); assert.deepEqual(answer(await act('withdraw', one, 'admin')), [409, 'already_withdrawn']);
  assert.equal((await act('approve', two, 'reviewer')).status, 200); assert.equal((await act('withdraw', '00000000-0000-4000-8000-00000000dead', 'reviewer')).status, 404);
});

test('nobody can label a provider as real, invent a model name, or list one for restricted data', async () => {
  for (const over of [{ mode: 'live' }, { name: 'gpt-large' }, { provider: 'hosted.example' }, { maxClassification: 'restricted' }, { inputPrice: 0.5 }, { timeoutMs: 60_000 }]) assert.deepEqual(answer(await propose(over)), [422, 'invalid_body'], JSON.stringify(over));
});

test('a fallback must be approved and in the same place or on this machine, when proposed and when approved', async () => {
  const place = async (location: string) => { const m = (await propose({ provider: 'simulated-b', location })).body.id as string; await act('approve', m, 'reviewer'); return m; };
  const local = await place('local'), priv = await place('private'), hosted = await place('hosted'), waiting = (await propose()).body.id;
  for (const [location, fallbackId, fine] of [['local', local, true], ['local', priv, false], ['private', priv, true], ['private', local, true], ['private', hosted, false], ['hosted', hosted, true], ['hosted', priv, false], ['hosted', waiting, false], ['hosted', '00000000-0000-4000-8000-00000000dead', false]] as const) {
    const r = await propose({ location, fallbackId }); assert.deepEqual(answer(r), fine ? [201, undefined] : [409, 'fallback_not_ready'], `${location} ${fallbackId}`); if (r.status === 201) await act('withdraw', r.body.id, 'reviewer');
  }
  const later = (await propose({ fallbackId: hosted })).body.id; await act('withdraw', hosted, 'admin'); assert.deepEqual(answer(await act('approve', later, 'reviewer')), [409, 'fallback_not_ready']);
});

test('one person\'s open proposals are limited, and nobody else is held up', async () => {
  let last; for (let i = 0; i < 11; i++) last = await propose(); assert.deepEqual(answer(last!), [409, 'too_many_proposals']);
  await role('sponsor', 'operator'); cookies.sponsor = (await t.login('sponsor@northline.example')).cookie; assert.equal((await propose({}, 'sponsor')).status, 201);
  await role('sponsor', 'sponsor'); cookies.sponsor = await t.as('sponsor');
});

test('a sponsor sets the budget, for the version they saw', async () => {
  const set = (by: string, expectedVersion: number, monthlyMicros = 5_000_000) => t.call(cookies[by]!, 'POST', `${A}/budget`, { monthlyMicros, requestsPerMinute: 60, expectedVersion });
  for (const by of ['admin', 'reviewer', 'operator', 'auditor']) assert.deepEqual(answer(await set(by, 0)), [403, 'role_not_permitted'], by);
  const both = await Promise.all([set('sponsor', 0), set('sponsor', 0, 9)]); assert.deepEqual(both.map(r => r.status).sort(), [200, 409], 'two at once: one wins');
  const stale = await set('sponsor', 0); assert.deepEqual(answer(stale), [409, 'budget_changed']); assert.deepEqual(await decisions(stale), ['budget.set deny budget_changed']);
  const now = await set('sponsor', 1, 7); assert.deepEqual([now.status, now.body.budget.version, now.body.budget.monthlyMicros, now.body.leftMicros], [200, 2, 7, 7]);
  for (const wrong of [-1, 0.5, 1e13]) assert.equal((await set('sponsor', 2, wrong)).status, 422);
  assert.equal((await t.owner.query("SELECT envelope->'data'->'before'->>'version' AS v FROM event WHERE envelope->>'type'='budget.set' ORDER BY seq DESC LIMIT 1")).rows[0].v, '1', 'the earlier values are kept in the event');
});
