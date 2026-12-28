import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { runWorker } from '../../apps/worker/worker.ts';
import { HARBOR, NORTHLINE } from '../../fixtures/seed.ts';
import { collectTasks } from '../../packages/module-kit/index.ts';
import { newToken, sha256 } from '../../packages/security/credentials.ts';
import { waitFor } from '../../scripts/local.ts';
import { openTestApi } from '../../tests/support.ts';
import type { AccessT } from './contract.ts';

let t: Awaited<ReturnType<typeof openTestApi>>;
const G = '/modules/governance', PASSWORD = 'a long test password';
const id = (role: string, org = NORTHLINE) => org.users.find(u => u.role === role)!.id;
const reinstate = (user: string) => t.owner.query("UPDATE membership SET status='active' WHERE user_id=$1", [user]);
const decisions = async (correlationId: unknown) => (await t.owner.query("SELECT action || ' ' || outcome || ' ' || reason_code AS d FROM policy_decision WHERE correlation_id=$1", [correlationId])).rows.map(r => r.d);
async function invite(admin: string, email: string, role = 'operator') {
  const token = newToken();
  return { token, reply: await t.call(admin, 'POST', `${G}/invitations`, { email, name: 'New Person', role, tokenHash: sha256(token) }) };
}
const accept = (token: string) => t.call('', 'POST', '/invitations/accept', { token, password: PASSWORD });
const WRITES = () => [[`${G}/invitations`, { email: 'x@northline.example', name: 'X', role: 'operator', tokenHash: 'a'.repeat(64) }], [`${G}/people/${id('sponsor')}/role`, { role: 'auditor' }], [`${G}/people/${id('sponsor')}/suspend`, undefined], [`${G}/stop`, { reason: 'A test' }], [`${G}/resume`, undefined]] as const;
before(async () => { t = await openTestApi(); });
after(() => t?.close());

test('no session, an expired session and a suspended person are refused everywhere', async () => {
  const expired = await t.as('admin'), suspended = await t.as('reviewer');
  await t.owner.query("UPDATE session SET expires_at = now() WHERE token_hash = $1", [sha256(expired.split('=')[1]!)]);
  await t.owner.query("UPDATE membership SET status='suspended' WHERE user_id=$1", [id('reviewer')]);
  try {
    for (const cookie of ['', expired, suspended]) {
      for (const [url, body] of WRITES()) assert.equal((await t.call(cookie, 'POST', url, body)).status, 401, url);
      assert.equal((await t.call(cookie, 'GET', `${G}/access`)).status, 401);
    }
  } finally { await reinstate(id('reviewer')); }
});

test('each role can do only what it may, and every refusal is recorded once', async () => {
  const may: Record<string, string[]> = { admin: ['access', 'invitations', 'role', 'suspend', 'stop', 'resume'], reviewer: ['access', 'stop', 'resume'], auditor: ['access'], sponsor: [], operator: [] };
  for (const [role, allowed] of Object.entries(may)) {
    const cookie = await t.as(role);
    assert.equal((await t.call(cookie, 'GET', `${G}/access`)).status, allowed.includes('access') ? 200 : 403, role);
    for (const [url, body] of WRITES()) {
      if (allowed.includes(url.split('/').at(-1)!)) continue;
      const r = await t.call(cookie, 'POST', url, body);
      assert.deepEqual([r.status, r.reason], [403, 'role_not_permitted'], `${role} ${url}`);
      assert.equal((await decisions(r.correlationId)).length, 1);
    }
  }
});

test('an admin invites someone, who joins, changes role, leaves and returns', async () => {
  const admin = await t.as('admin'), { token, reply } = await invite(admin, 'Joining@Northline.example');
  assert.equal(reply.status, 201); assert.ok(!JSON.stringify(reply.body).includes(token));
  assert.deepEqual(await decisions(reply.correlationId), ['membership.invite allow permitted']);
  const person = reply.body.personId, listed = async () => (await t.call(admin, 'GET', `${G}/access`)).body.people.find((p: { id: string }) => p.id === person);
  assert.equal((await listed()).status, 'invited'); assert.equal((await listed()).invitedUntil, reply.body.expiresAt);
  assert.equal((await accept(token)).status, 200);
  const joined = await t.login('joining@northline.example', PASSWORD);
  assert.equal(joined.body.role, 'operator');

  assert.equal((await t.call(admin, 'POST', `${G}/people/${person}/role`, { role: 'auditor' })).status, 200);
  assert.equal((await t.call(joined.cookie, 'GET', '/session')).status, 401, 'signed out by the role change');
  const again = await t.login('joining@northline.example', PASSWORD);
  assert.equal(again.body.role, 'auditor');
  assert.equal((await t.call(admin, 'POST', `${G}/people/${person}/suspend`)).status, 200);
  assert.equal((await t.call(again.cookie, 'GET', '/session')).status, 401);
  assert.deepEqual(await listed().then(p => [p.status, p.invitedUntil]), ['suspended', null]);
  // Someone whose access ended cannot be changed, or suspended again.
  for (const [path, body] of [['role', { role: 'admin' }], ['suspend', undefined]] as const) {
    const r = await t.call(admin, 'POST', `${G}/people/${person}/${path}`, body);
    assert.deepEqual([r.status, r.reason, await decisions(r.correlationId)], [409, 'access_ended', [`membership.${path === 'role' ? 'change' : 'suspend'} deny access_ended`]]);
  }
  const back = await invite(admin, 'joining@northline.example', 'sponsor');
  assert.notEqual(back.reply.body.personId, person); assert.equal((await accept(back.token)).status, 200);
  assert.equal((await t.login('joining@northline.example', PASSWORD)).body.userId, back.reply.body.personId);
  assert.deepEqual(await listed().then(p => [p.status, p.retired]), ['suspended', true]);
  assert.equal((await t.owner.query("SELECT envelope->'data'->>'replacesPersonId' AS r FROM event WHERE envelope->'data'->>'personId' = $1 AND envelope->>'type' = 'membership.invited'", [back.reply.body.personId])).rows[0].r, person);
  assert.deepEqual((await t.owner.query("SELECT envelope->>'type' AS t FROM event WHERE envelope->'data'->>'personId' = $1 ORDER BY seq", [person])).rows.map(r => r.t),
    ['membership.invited', 'membership.role_changed', 'membership.suspended']);
});

test('an admin cannot change their own access, or people elsewhere, or invite someone already here', async () => {
  const admin = await t.as('admin');
  for (const [path, body] of [['role', { role: 'operator' }], ['suspend', undefined]] as const) {
    const own = await t.call(admin, 'POST', `${G}/people/${id('admin')}/${path}`, body);
    assert.deepEqual([own.status, own.reason], [403, 'separation_of_duties']);
    for (const other of [id('operator', HARBOR), crypto.randomUUID()]) {
      const r = await t.call(admin, 'POST', `${G}/people/${other}/${path}`, body);
      assert.deepEqual([r.status, r.reason], [404, 'not_found'], 'the same answer whether or not the person exists');
      assert.equal((await decisions(r.correlationId)).length, 1);
    }
  }
  for (const email of [NORTHLINE.users[1]!.email, HARBOR.users[1]!.email]) assert.deepEqual(await invite(admin, email).then(async r => [r.reply.status, r.reply.reason, await decisions(r.reply.correlationId)]), [409, 'cannot_invite', ['membership.invite deny cannot_invite']]);
  const same = await t.call(admin, 'POST', `${G}/people/${id('operator')}/role`, { role: 'operator' });
  assert.deepEqual([same.status, same.reason, await decisions(same.correlationId)], [409, 'same_role', ['membership.change deny same_role']]);
  assert.equal((await t.call(admin, 'POST', `${G}/people/${id('operator')}/role`, { role: 'root' })).status, 422);
  const harbor = (await t.call(await t.as('admin', HARBOR), 'GET', `${G}/access`)).body as AccessT;
  assert.deepEqual(harbor.people.map(p => p.id).sort(), HARBOR.users.map(u => u.id).sort());
  const token = sha256(newToken()), send = (email: string) => t.call(admin, 'POST', `${G}/invitations`, { email, name: 'Same link', role: 'operator', tokenHash: token });
  assert.equal((await send('one@northline.example')).status, 201); const reused = await send('two@northline.example');
  assert.deepEqual([reused.status, reused.reason, await decisions(reused.correlationId)], [409, 'link_already_used', ['membership.invite deny link_already_used']]);
  assert.equal((await t.owner.query("SELECT 1 FROM app_user WHERE email='two@northline.example'")).rowCount, 0, 'nothing is left behind');
});

test('repeating a request changes nothing twice', async () => {
  const admin = await t.as('admin'), body = { email: 'twice@northline.example', name: 'Twice', role: 'operator', tokenHash: sha256(newToken()) };
  const replies = await Promise.all([1, 2, 3].map(() => t.call(admin, 'POST', `${G}/invitations`, body, 'same-invitation')));
  assert.deepEqual(new Set(replies.map(r => r.body.personId)).size, 1); assert.deepEqual(replies.map(r => r.status), [201, 201, 201]);
  assert.equal((await t.owner.query('SELECT count(*)::int AS n FROM invitation WHERE user_id=$1', [replies[0]!.body.personId])).rows[0].n, 1);
});

test('stopping cancels queued work, and only someone else can resume', async () => {
  const admin = await t.as('admin'), reviewer = await t.as('reviewer'), sponsor = await t.as('sponsor'), operator = await t.as('operator');
  const idea = (await t.call(sponsor, 'POST', '/initiatives', { title: 'Service desk intake', problem: 'Cases wait too long to be sorted.' })).body.id;
  await t.call(reviewer, 'POST', `/initiatives/${idea}/approve`);
  const run = (await t.call(operator, 'POST', '/runs', { initiativeId: idea })).body.id;
  assert.equal((await t.call(reviewer, 'POST', `${G}/resume`)).reason, 'not_stopped');
  assert.equal((await t.call(admin, 'POST', `${G}/stop`, { reason: 'Wrong answers reported' })).status, 200);
  const worker = new AbortController(), working = runWorker(t.workerPool, collectTasks([]), { signal: worker.signal, leaseMs: 5000 });
  try {
    await waitFor('the run to be cancelled', async () => (await t.call(operator, 'GET', `/runs/${run}`)).body.status === 'cancelled');
    const { stop } = (await t.call(await t.as('auditor'), 'GET', `${G}/access`)).body as AccessT;
    assert.deepEqual([stop.stopped, stop.byId, stop.by, stop.reason], [true, id('admin'), 'Avery Cole', 'Wrong answers reported']);
    assert.equal((await t.call(operator, 'POST', '/runs', { initiativeId: idea })).reason, 'platform_stopped');
    assert.equal((await invite(admin, 'later@northline.example')).reply.reason, 'platform_stopped');
    assert.equal((await t.call(admin, 'POST', `${G}/people/${id('sponsor')}/suspend`)).status, 200, 'suspending still works');
    const second = await t.call(reviewer, 'POST', `${G}/stop`, { reason: 'Taking over the stop' });
    assert.deepEqual([second.status, second.reason, await decisions(second.correlationId)], [409, 'already_stopped', ['platform.stop deny already_stopped']]);
    assert.equal((await t.call(admin, 'POST', `${G}/resume`)).reason, 'separation_of_duties');
    assert.equal((await t.call(reviewer, 'POST', `${G}/resume`)).status, 200);
    assert.equal((await t.call(operator, 'POST', '/runs', { initiativeId: idea })).status, 202);
  } finally { worker.abort(); await working; await reinstate(id('sponsor')); }
});

test('with no policy an admin can still see people, suspend and stop, but not invite', async () => {
  const admin = await t.as('admin'), reviewer = await t.as('reviewer');
  await t.owner.query('UPDATE policy_version SET active=false WHERE tenant_id=$1', [NORTHLINE.id]);
  try {
    assert.equal((await t.call(admin, 'GET', `${G}/access`)).status, 200);
    assert.equal((await t.call(admin, 'POST', `${G}/people/${id('operator')}/suspend`)).status, 200);
    assert.equal((await t.call(admin, 'POST', `${G}/stop`, { reason: 'Policy is missing' })).status, 200);
    assert.equal((await t.call(reviewer, 'POST', `${G}/resume`)).status, 200);
    assert.equal((await invite(admin, 'none@northline.example')).reply.reason, 'policy_unavailable');
  } finally { await t.owner.query('UPDATE policy_version SET active=true WHERE tenant_id=$1', [NORTHLINE.id]); await reinstate(id('operator')); }
});
