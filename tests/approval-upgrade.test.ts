// Migration 025 on a database that already has approvals, restricted records and policies that let admins approve.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { HARBOR, NORTHLINE, POLICY } from '../fixtures/seed.ts';
import { permits, policyProblems } from '../packages/security/policy.ts';
import { openTestApi } from './support.ts';

test('an existing database: old approvals end, restricted text goes, and no active policy lets an admin or operator approve', async () => {
  const t = await openTestApi(), db = await t.owner.connect(), dir = new URL('../packages/persistence/migrations/', import.meta.url);
  const run = (f: string) => db.query(readFileSync(new URL(f, dir), 'utf8').replaceAll('search_path = public', 'search_path = older').replaceAll('ON SCHEMA public', 'ON SCHEMA older'));
  const files = readdirSync(dir).sort(), person = NORTHLINE.users.find(u => u.role === 'operator')!, boss = NORTHLINE.users.find(u => u.role === 'reviewer')!;
  try {
    await db.query('BEGIN'); await db.query('CREATE SCHEMA older'); await db.query('SET LOCAL search_path = older');
    for (const f of files.filter(f => f < '025')) await run(f);
    // Northline's policy keeps the rule, so what ends its approvals is not a new policy.
    const third = { id: '00000000-0000-4000-8000-000000000003', name: 'Third' }, fourth = { id: '00000000-0000-4000-8000-000000000004', name: 'Fourth' };
    const loose = { ...POLICY, allow: { ...POLICY.allow, 'approval.decide': ['admin', 'reviewer', 'sponsor'], 'release.approve': ['operator'], 'policy.activate': ['admin'] } };
    for (const [org, rules] of [[NORTHLINE, POLICY], [HARBOR, loose], [third, 'unreadable'], [fourth, { allow: { 'release.approve': 'admin' } }]] as const) {
      await db.query('INSERT INTO organization VALUES ($1,$2)', [org.id, org.name]); await db.query('INSERT INTO policy_version (tenant_id,version,rules,active) VALUES ($1,1,$2,true)', [org.id, JSON.stringify(rules)]);
    }
    for (const u of [person, boss]) { await db.query('INSERT INTO app_user (id,email,name,password_hash) VALUES ($1,$2,$3,$4)', [u.id, u.email, u.name, 'x']); await db.query('INSERT INTO membership (tenant_id,user_id,role) VALUES ($1,$2,$3)', [NORTHLINE.id, u.id, u.role]); }
    const idea = (await db.query("INSERT INTO initiative (id,tenant_id,title,problem,created_by) VALUES (gen_random_uuid(),$1,'t','p',$2) RETURNING id", [NORTHLINE.id, person.id])).rows[0].id;
    const add = async (status: string, classification: string) => {
      const { rows: [c] } = await db.query("INSERT INTO service_case (id,tenant_id,reference,category,summary,classification) VALUES (gen_random_uuid(),$1,gen_random_uuid()::text,'device','Zebra',$2) RETURNING id", [NORTHLINE.id, classification]);
      const { rows: [r] } = await db.query("INSERT INTO run (id,tenant_id,initiative_id,status,trace_id,correlation_id,created_by) VALUES (gen_random_uuid(),$1,$2,$3,'t','c',$4) RETURNING id", [NORTHLINE.id, idea, status === 'used' ? 'completed' : 'waiting', person.id]);
      return (await db.query(`INSERT INTO approval (id,tenant_id,run_id,action,record_id,revision,payload,payload_hash,source,policy_version,requested_by,status,approver_id,reason,decided_at,used_at)
        VALUES (gen_random_uuid(),$1,$2,'data.import',$3,'1','{}',repeat('0',64),'Zebra',1,$4,$5,$6,$7,$8,$9) RETURNING id`, [NORTHLINE.id, r.id, c.id, person.id, status, ...(status === 'waiting' ? [null, null, null, null] : [boss.id, 'ok', new Date(Date.now() + 5000), status === 'used' ? new Date(Date.now() + 5000) : null])])).rows[0].id as string;
    };
    const waiting = await add('waiting', 'internal'), approved = await add('approved', 'internal'), used = await add('used', 'internal'), hidden = await add('used', 'restricted');
    for (const f of files.filter(f => f >= '025')) await run(f);

    const rows = new Map((await db.query('SELECT id, status, void_reason, source, source_hidden, change_name FROM approval')).rows.map(({ id, ...r }) => [id, r]));
    for (const id of [waiting, approved]) assert.deepEqual(rows.get(id), { status: 'void', void_reason: 'approval_mismatch', source: 'Zebra', source_hidden: false, change_name: null });
    assert.deepEqual([rows.get(used), rows.get(hidden)], [{ status: 'used', void_reason: null, source: 'Zebra', source_hidden: false, change_name: null }, { status: 'used', void_reason: null, source: null, source_hidden: true, change_name: null }]);

    const now = async (org: { id: string }) => (await db.query('SELECT version, rules, note, based_on FROM policy_version WHERE tenant_id=$1 AND active', [org.id])).rows;
    const [mine] = await now(HARBOR); assert.deepEqual([mine.version, mine.based_on, mine.note], [2, 1, 'Platform update: admins and operators no longer approve']);
    assert.deepEqual(mine.rules, { ...POLICY, allow: { ...POLICY.allow, 'approval.decide': ['reviewer', 'sponsor'], 'release.approve': [], 'policy.activate': ['reviewer'] } }); assert.deepEqual(policyProblems(mine.rules), []);
    // Nobody is locked out: an admin can draft and a reviewer can activate.
    assert.deepEqual([permits(mine, { role: 'admin', stopped: false, action: 'policy.draft' }).allow, permits(mine, { role: 'reviewer', stopped: false, action: 'policy.activate' }, false).allow], [true, true]);
    assert.deepEqual((await db.query('SELECT rules FROM policy_version WHERE tenant_id=$1 AND version=1', [HARBOR.id])).rows[0].rules, loose, 'the old version stays on record');
    for (const [org, rules] of [[NORTHLINE, POLICY], [third, 'unreadable'], [fourth, { allow: { 'release.approve': 'admin' } }]] as const) assert.deepEqual((await now(org)).map(r => [r.version, r.rules]), [[1, rules]], 'untouched');
  } finally { await db.query('ROLLBACK'); db.release(); await t.close(); }
});
