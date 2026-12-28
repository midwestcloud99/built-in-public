import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { HARBOR, NORTHLINE, POLICY } from '../../fixtures/seed.ts';
import { policyProblems } from '../../packages/security/policy.ts';
import { openTestApi } from '../../tests/support.ts';
import type { PoliciesT, PolicyVersionT } from './contract.ts';

let t: Awaited<ReturnType<typeof openTestApi>>;
const P = '/modules/governance/policies', id = (role: string, org = NORTHLINE) => org.users.find(u => u.role === role)!.id;
const list = async (cookie: string) => (await t.call(cookie, 'GET', P)).body as PoliciesT;
const active = async (cookie: string) => (await list(cookie)).items.find(p => p.status === 'active')!;
const decisions = async (correlationId: unknown) => (await t.owner.query("SELECT action || ' ' || outcome || ' ' || reason_code AS d FROM policy_decision WHERE correlation_id=$1", [correlationId])).rows.map(r => r.d);
/** Drafts from whatever is active now. */
async function draft(cookie: string, change: Record<string, string[]>, note = 'A test change') {
  const from = await active(cookie);
  return t.call(cookie, 'POST', P, { note, basedOn: from.version, allow: { ...from.allow, ...change } });
}
/** Without `replaces`, sends the policy the page would show as active now. */
const readable = async () => (await t.owner.query("SELECT version FROM policy_version WHERE tenant_id=$1 AND active AND rules ? 'allow'", [NORTHLINE.id])).rows[0]?.version ?? null;
const activate = async (cookie: string, policy: string, key?: string, replaces?: number | null) => t.call(cookie, 'POST', `${P}/${policy}/activate`, { replaces: replaces === undefined ? await readable() : replaces }, key);
/** Goes back to an earlier policy the way the product does: a draft and a second person. */
async function goBack(to: PolicyVersionT) {
  const made = await draft(await t.as('admin'), Object.fromEntries([...new Set([...Object.keys(to.allow!), 'run.read'])].map(a => [a, to.allow![a] ?? []])), `Back to policy ${to.version}`);
  assert.equal((await activate(await t.as('reviewer'), made.body.id)).status, 200);
}
const refused = async (r: Awaited<ReturnType<typeof activate>>, status: number, reason: string, action = 'policy.activate') => {
  assert.deepEqual([r.status, r.reason], [status, reason]); assert.deepEqual(await decisions(r.correlationId), [`${action} deny ${reason}`]);
};
before(async () => { t = await openTestApi(); });
after(() => t?.close());

test('an admin drafts, a reviewer activates, and the change takes effect at once', async () => {
  const admin = await t.as('admin'), reviewer = await t.as('reviewer'), operator = await t.as('operator'), first = await active(admin);
  const propose = () => t.call(operator, 'POST', '/initiatives', { title: 'An idea', problem: 'Operators see problems first.' });
  assert.equal((await propose()).status, 403);
  const made = await draft(admin, { 'initiative.create': ['operator', 'sponsor', 'operator'] }, 'Operators see problems first');
  assert.equal(made.status, 201); assert.deepEqual(await decisions(made.correlationId), ['policy.draft allow permitted']);
  assert.equal((await propose()).status, 403, 'a draft changes nothing');
  const seen = (await list(reviewer)).items.find(p => p.id === made.body.id)!;
  assert.deepEqual([seen.status, seen.author, seen.basedOn, seen.problems], ['draft', 'Avery Cole', first.version, []]);
  assert.deepEqual(seen.changes, [{ action: 'initiative.create', role: 'operator', added: true }]);
  assert.deepEqual(seen.allow!['initiative.create'], ['sponsor', 'operator'], 'stored once, in a fixed order');

  assert.equal((await activate(reviewer, made.body.id)).status, 200); assert.equal((await propose()).status, 201);
  const now = await active(admin);
  assert.deepEqual([now.id, now.approver], [made.body.id, 'Jordan Blake']);
  await refused(await activate(reviewer, made.body.id), 409, 'already_active');

  // Going back takes two people as well.
  await refused(await activate(reviewer, first.id), 409, 'restore_needs_draft');
  await goBack(first); assert.equal((await propose()).status, 403);
  assert.deepEqual((await t.owner.query("SELECT envelope->>'type' AS t, envelope->'data'->>'restored' AS r FROM event WHERE tenant_id=$1 AND envelope->>'type' LIKE 'policy.%' ORDER BY seq", [NORTHLINE.id])).rows,
    [{ t: 'policy.drafted', r: null }, { t: 'policy.activated', r: null }, { t: 'policy.drafted', r: null }, { t: 'policy.activated', r: null }]);
});

test('only the right roles can read, draft and activate', async () => {
  const made = await draft(await t.as('admin'), { 'run.read': ['admin'] }), from = await active(await t.as('admin'));
  for (const role of ['admin', 'sponsor', 'reviewer', 'operator', 'auditor']) {
    const cookie = await t.as(role);
    assert.equal((await t.call(cookie, 'GET', P)).status, ['admin', 'reviewer', 'auditor'].includes(role) ? 200 : 403, role);
    if (role !== 'admin') await refused(await t.call(cookie, 'POST', P, { note: 'Not mine to draft', basedOn: from.version, allow: {} }), 403, 'role_not_permitted', 'policy.draft');
    if (role !== 'reviewer') await refused(await activate(cookie, made.body.id), 403, 'role_not_permitted');
  }
  for (const other of [(await active(await t.as('admin', HARBOR))).id, crypto.randomUUID()]) await refused(await activate(await t.as('reviewer'), other), 404, 'not_found');
});

test('an author cannot activate their own draft, even after changing role', async () => {
  const made = await draft(await t.as('admin'), { 'run.read': ['admin', 'operator'] });
  await t.owner.query("UPDATE membership SET role='reviewer' WHERE user_id=$1", [id('admin')]);
  try { await refused(await activate(await t.as('admin'), made.body.id), 403, 'separation_of_duties'); }
  finally { await t.owner.query("UPDATE membership SET role='admin' WHERE user_id=$1", [id('admin')]); }
  const db = await t.owner.connect();
  try {
    await db.query('BEGIN'); await db.query("SELECT set_config('app.tenant_id',$1,true)", [NORTHLINE.id]);
    await assert.rejects(db.query('SELECT activate_policy($1,$2)', [made.body.id, id('admin')]), /author tried/, 'the database refuses too');
  } finally { await db.query('ROLLBACK'); db.release(); }
});

test('a policy that fails its tests can be drafted but not activated', async () => {
  const admin = await t.as('admin'), reviewer = await t.as('reviewer');
  const unsafe: [Record<string, string[]>, RegExp][] = [[{ 'policy.draft': [] }, /Nobody could use policy.draft/], [{ 'run.start': ['auditor'] }, /Auditors may only read/], [{ 'decision.read': ['admin'] }, /Auditors must be able/], [{ 'platform.stop': ['operator'] }, /fixed roles/],
    [{ 'membership.invite': ['admin', 'operator'] }, /Only admins may have membership.invite/], [{ 'membership.change': ['sponsor'] }, /Only admins may have membership.change/],
    [{ 'release.approve': ['reviewer', 'admin'] }, /never approve.*release.approve/], [{ 'approval.decide': ['operator'] }, /never approve.*approval.decide/]];
  for (const [change, problem] of unsafe) {
    const made = await draft(admin, change); assert.equal(made.status, 201);
    assert.match((await list(admin)).items.find(p => p.id === made.body.id)!.problems.join(), problem);
    await refused(await activate(reviewer, made.body.id), 403, 'policy_not_ready');
  }
  assert.equal((await draft(admin, { 'run.start': ['root'] })).status, 422); assert.equal((await draft(admin, { 'run.erase': ['admin'] })).status, 422);
  await refused(await draft(admin, {}), 409, 'policy_unchanged', 'policy.draft');
  assert.deepEqual(policyProblems(POLICY), []);
  assert.deepEqual(policyProblems({ ...POLICY, constraints: { ...POLICY.constraints, approverMustDifferFromProposer: false } }), ['Both approval safeguards must stay on.']);
});

test('two activations at once leave one active policy, and the outdated draft is refused', async () => {
  const admin = await t.as('admin'), reviewer = await t.as('reviewer'), before = await active(admin);
  const drafts = await Promise.all([draft(admin, { 'run.read': ['admin', 'auditor'] }), draft(admin, { 'run.read': ['admin', 'reviewer'] })]);
  assert.equal(new Set(drafts.map(d => d.body.version)).size, 2);
  const results = await Promise.all(drafts.map(d => activate(reviewer, d.body.id, undefined, before.version)));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  await refused(results.find(r => r.status === 409)!, 409, 'policy_changed');
  await refused(await activate(reviewer, drafts[results.findIndex(r => r.status === 409)]!.body.id), 409, 'policy_outdated');
  assert.equal((await t.owner.query('SELECT count(*)::int AS n FROM policy_version WHERE tenant_id=$1 AND active', [NORTHLINE.id])).rows[0].n, 1);
  await refused(await t.call(admin, 'POST', P, { note: 'From an old one', basedOn: before.version, allow: {} }), 409, 'policy_outdated', 'policy.draft');
  const next = await draft(admin, { 'run.read': before.allow!['run.read']! }), replaces = await readable();
  const again = await Promise.all([1, 2].map(() => activate(reviewer, next.body.id, 'same-activation', replaces)));
  assert.deepEqual(again.map(r => r.status), [200, 200], 'a repeated request is one change');
});

test('activating waits for work being saved, and work after it follows the new policy', async () => {
  const admin = await t.as('admin'), reviewer = await t.as('reviewer'), before = await active(admin), made = await draft(admin, { 'initiative.create': ['admin'] });
  const work = await t.owner.connect(); let done = false;
  try {
    await work.query('BEGIN'); await work.query("SELECT set_config('app.tenant_id',$1,true)", [NORTHLINE.id]); await work.query('SELECT lock_organization(false)');
    const pending = activate(reviewer, made.body.id).then(r => { done = true; return r; });
    await new Promise(r => setTimeout(r, 400)); assert.equal(done, false);
    await work.query('COMMIT'); assert.equal((await pending).status, 200);
  } finally { await work.query('ROLLBACK').catch(() => {}); work.release(); }
  assert.equal((await t.call(await t.as('sponsor'), 'POST', '/initiatives', { title: 'Too late', problem: 'The policy has changed.' })).status, 403);
  await goBack(before);
});

test('with no readable policy a reviewer can restore an earlier one, but not while stopped and not a new draft', async () => {
  const admin = await t.as('admin'), reviewer = await t.as('reviewer'), good = await active(admin), made = await draft(admin, { 'run.read': ['auditor'] });
  const breakIt = [() => t.owner.query('UPDATE policy_version SET active=false WHERE tenant_id=$1', [NORTHLINE.id]),
    () => t.owner.query(`WITH off AS (UPDATE policy_version SET active=false WHERE tenant_id=$1) INSERT INTO policy_version (tenant_id,version,rules,active) SELECT $1, max(version)+1, '{"broken":true}', false FROM policy_version WHERE tenant_id=$1`, [NORTHLINE.id])
      .then(() => t.owner.query('UPDATE policy_version SET active=true WHERE tenant_id=$1 AND rules ? $2', [NORTHLINE.id, 'broken']))];
  for (const [i, breaks] of breakIt.entries()) {
    const reason = i ? 'policy_invalid' : 'policy_unavailable';
    await breaks();
    assert.equal((await t.call(reviewer, 'GET', '/initiatives')).reason, reason);
    const seen = (await list(reviewer)).items.find(p => p.id === good.id) as PolicyVersionT;
    assert.deepEqual([seen.status, seen.changes, seen.problems], ['earlier', null, []], 'the list still works'); assert.deepEqual(seen.additions, []);
    await refused(await activate(reviewer, good.id, undefined, good.version), 409, 'policy_changed');
    await refused(await activate(reviewer, made.body.id), 403, reason);
    await refused(await activate(admin, good.id), 403, 'role_not_permitted');
    assert.equal((await t.call(admin, 'POST', '/modules/governance/stop', { reason: 'No policy' })).status, 200);
    await refused(await activate(reviewer, good.id), 403, 'platform_stopped');
    assert.equal((await t.call(reviewer, 'POST', '/modules/governance/resume')).status, 200);
    assert.equal((await activate(reviewer, good.id)).status, 200);
    assert.equal((await t.call(reviewer, 'GET', '/initiatives')).status, 200);
  }
});

test('a policy older than a needed action can still be restored in an emergency, and says what it adds', async () => {
  const reviewer = await t.as('reviewer'), { 'policy.draft': _d, 'policy.activate': _a, ...allow } = POLICY.allow, old = crypto.randomUUID();
  await t.owner.query('UPDATE policy_version SET active=false WHERE tenant_id=$1', [NORTHLINE.id]);
  await t.owner.query('INSERT INTO policy_version (id,tenant_id,version,rules,activated_at) SELECT $1, $2, max(version)+1, $3, now() FROM policy_version WHERE tenant_id=$2', [old, NORTHLINE.id, { ...POLICY, allow }]);
  const seen = (await list(reviewer)).items.find(p => p.id === old)!;
  assert.deepEqual([seen.problems, seen.additions], [[], [{ action: 'policy.draft', role: 'admin' }, { action: 'policy.activate', role: 'reviewer' }]]);
  assert.equal((await activate(reviewer, old)).status, 200);
  const now = await active(reviewer);
  assert.notEqual(now.id, old, 'the old version is untouched'); assert.deepEqual([now.basedOn, now.author, now.approver, now.problems], [seen.version, null, 'Jordan Blake', []]);
  assert.deepEqual(now.allow, { ...allow, 'policy.draft': ['admin'], 'policy.activate': ['reviewer'] });
});

test('after going back to older code, a draft says which newer rights it takes away, and someone has to confirm them', async () => {
  const admin = await t.as('admin'), was = await active(admin), extra = { 'rocket.launch': ['operator'], 'alpha.read': ['admin'], 'nobody.has': [] };
  await t.owner.query("UPDATE policy_version SET rules = jsonb_set(rules, '{allow}', rules->'allow' || $2) WHERE id=$1", [was.id, extra]);
  try {
    assert.deepEqual((await active(admin)).unknownActions, ['alpha.read', 'rocket.launch']);
    const propose = (dropping?: string[]) => t.call(admin, 'POST', P, { note: 'On older code', basedOn: was.version, allow: { ...was.allow, 'run.read': ['admin'] }, ...(dropping ? { dropping } : {}) });
    for (const some of [undefined, [], ['rocket.launch'], ['rocket.launch', 'other.action'], ['rocket.launch', 'rocket.launch']]) { const r = await propose(some); assert.deepEqual([r.status, r.reason], [409, 'policy_drops_actions'], JSON.stringify(some)); assert.deepEqual(await decisions(r.correlationId), ['policy.draft deny policy_drops_actions']); }
    const made = await propose(['rocket.launch', 'alpha.read']); assert.equal(made.status, 201);
    // Ending those rights is a change of its own, and needs the same confirmation.
    const only = (dropping?: string[]) => t.call(admin, 'POST', P, { note: 'Only the unknown rights', basedOn: was.version, allow: was.allow, ...(dropping ? { dropping } : {}) });
    assert.equal((await only()).reason, 'policy_drops_actions'); assert.equal((await only(['alpha.read'])).reason, 'policy_drops_actions');
    const bare = await only(['alpha.read', 'rocket.launch']); assert.equal(bare.status, 201, bare.reason);
    const shown = (await list(admin)).items.find(p => p.id === bare.body.id)!; assert.deepEqual([shown.changes, shown.unknownActions, shown.problems], [[], [], []]);
    assert.deepEqual((await t.owner.query("SELECT envelope->'data'->'dropped' AS d FROM event WHERE envelope->'data'->>'policyId'=$1", [made.body.id])).rows[0].d, ['alpha.read', 'rocket.launch'], 'on record');
  } finally { await t.owner.query('UPDATE policy_version SET rules = rules #- $2 #- $3 #- $4 WHERE id=$1', [was.id, ...Object.keys(extra).map(a => ['allow', a])]); }
  const r = await t.call(admin, 'POST', P, { note: 'Not needed', basedOn: was.version, allow: { ...was.allow, 'run.read': ['admin'] }, dropping: ['rocket.launch'] }); assert.equal(r.reason, 'policy_drops_actions', 'it must match what is there');
});

test('a policy that let admins approve can be restored without that right, and says so', async () => {
  const reviewer = await t.as('reviewer'), old = crypto.randomUUID(), allow = { ...POLICY.allow, 'initiative.approve': ['admin', 'sponsor'], 'policy.activate': ['admin', 'reviewer'] };
  await t.owner.query('UPDATE policy_version SET active=false WHERE tenant_id=$1', [NORTHLINE.id]);
  await t.owner.query('INSERT INTO policy_version (id,tenant_id,version,rules,activated_at) SELECT $1, $2, max(version)+1, $3, now() FROM policy_version WHERE tenant_id=$2', [old, NORTHLINE.id, { ...POLICY, allow }]);
  const seen = (await list(reviewer)).items.find(p => p.id === old)!;
  assert.deepEqual([seen.problems, seen.additions, seen.removals.sort((a, b) => a.action < b.action ? -1 : 1)], [[], [], [{ action: 'initiative.approve', role: 'admin' }, { action: 'policy.activate', role: 'admin' }]]);
  assert.equal((await activate(reviewer, old)).status, 200);
  const now = await active(reviewer); assert.deepEqual([now.allow, now.problems], [{ ...allow, 'initiative.approve': ['sponsor'], 'policy.activate': ['reviewer'] }, []]);
  await goBack({ ...now, allow: POLICY.allow });
});

test('an active policy that does not mention newer actions says which, and only a draft and a second person bring them back', async () => {
  const admin = await t.as('admin'), reviewer = await t.as('reviewer'), was = await active(admin), first = 1000;
  const { 'release.propose': _p, 'release.approve': _a, 'model.read': _m, ...old } = POLICY.allow, over = (allow: object) => ({ ...POLICY, allow: { ...old, 'mapping.propose': [], ...allow } });
  const add = (version: number, rules: unknown, used: boolean) => t.owner.query('INSERT INTO policy_version (tenant_id,version,rules,activated_at) VALUES ($1,$2,$3,$4)', [NORTHLINE.id, version, rules, used ? new Date() : null]);
  const use = async (version: number) => { await t.owner.query('UPDATE policy_version SET active=false WHERE tenant_id=$1', [NORTHLINE.id]); await t.owner.query('UPDATE policy_version SET active=true WHERE tenant_id=$1 AND version=$2', [NORTHLINE.id, version]); };
  const can = async (role: string) => (await t.call(await t.as(role), 'GET', '/session')).body.allowedActions as string[];
  await t.owner.query("UPDATE policy_version SET rules = rules #- '{allow,model.read}' WHERE tenant_id=$1", [NORTHLINE.id]);
  assert.deepEqual((await list(admin)).missing.map(m => m.action), ['model.read'], 'nothing else');
  await add(first, over({}), true); await add(first + 1, over({ 'release.propose': ['sponsor'], 'release.approve': ['admin', 'reviewer'] }), true); await add(first + 2, over({ 'release.propose': ['operator', 'sponsor'] }), true);
  await add(first + 3, over({ 'release.propose': ['admin'], 'release.approve': ['sponsor'], 'model.read': ['admin'] }), false); // Never active, so not what anyone had.
  await use(first);
  const missing = (await list(reviewer)).missing.sort((a, b) => a.action < b.action ? -1 : 1);
  assert.deepEqual(missing, [{ action: 'model.read', roles: [], from: null }, { action: 'release.approve', roles: ['reviewer'], from: first + 1 }, { action: 'release.propose', roles: ['operator', 'sponsor'], from: first + 2 }], 'and mapping.propose, listed for nobody, is a choice');
  assert.ok(!(await can('operator')).includes('release.propose') && !(await can('reviewer')).includes('release.approve'), 'nothing is given by itself');

  // A draft that leaves them out does not hide that. One that lists nobody says so, and is a change even with the same permissions.
  const from = await active(admin), save = (allow: object) => t.call(admin, 'POST', P, { note: 'Newer actions', basedOn: from.version, allow: { ...from.allow, ...allow } });
  await refused(await save({}), 409, 'policy_unchanged', 'policy.draft');
  const none = await save({ 'model.read': [] }); assert.equal(none.status, 201, none.reason);
  assert.deepEqual((await list(admin)).items.find(p => p.id === none.body.id)!.allow!['model.read'], []);
  const made = await save(Object.fromEntries(missing.map(m => [m.action, m.roles]))); assert.equal(made.status, 201, made.reason);
  await refused(await activate(admin, made.body.id), 403, 'role_not_permitted'); assert.equal((await list(admin)).missing.length, 3, 'a draft changes nothing');
  assert.equal((await activate(reviewer, made.body.id)).status, 200);
  assert.deepEqual((await list(admin)).missing, []); assert.ok((await can('operator')).includes('release.propose') && (await can('reviewer')).includes('release.approve'));
  await t.owner.query('UPDATE policy_version SET active=false WHERE tenant_id=$1', [NORTHLINE.id]); assert.deepEqual((await list(reviewer)).missing, [], 'with no policy there is nothing to add to');
  await use(was.version);
  await t.owner.query("UPDATE policy_version SET rules = jsonb_set(rules, '{allow,model.read}', $2) WHERE tenant_id=$1 AND active", [NORTHLINE.id, JSON.stringify(POLICY.allow['model.read'])]);
});

test('many drafts do not hide the policies to go back to', async () => {
  const admin = await t.as('admin'), earlier = (await list(admin)).items.filter(p => p.status === 'earlier').length;
  assert.ok(earlier > 0);
  await t.owner.query("INSERT INTO policy_version (tenant_id,version,rules,note) SELECT $1, (SELECT max(version) FROM policy_version WHERE tenant_id=$1) + n, $2, 'Flood' FROM generate_series(1,60) n", [NORTHLINE.id, POLICY]);
  const { items } = await list(admin);
  assert.equal(items.filter(p => p.status === 'earlier').length, earlier); assert.equal(items.filter(p => p.status === 'draft').length, 50);
});

test('only an admin can change roles, even under a policy from before that was tested', async () => {
  const sponsor = await t.as('sponsor'), was = await active(await t.as('admin'));
  await t.owner.query("UPDATE policy_version SET rules = jsonb_set(rules, '{allow,membership.change}', '[\"sponsor\"]') WHERE id=$1", [was.id]);
  try {
    const r = await t.call(sponsor, 'POST', `/modules/governance/people/${id('admin')}/role`, { role: 'operator' });
    await refused(r, 403, 'role_not_permitted', 'membership.change');
  } finally { await t.owner.query('UPDATE policy_version SET rules = jsonb_set(rules, $2, $3) WHERE id=$1', [was.id, '{allow,membership.change}', JSON.stringify(['admin'])]); }
});
