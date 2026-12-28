// Fictional organizations and synthetic records. IDs are fixed so every module and test can refer to them.
import pg from 'pg';
import { hashPassword } from '../packages/security/credentials.ts';
import type { Role } from '../packages/contracts/index.ts';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
type Person = { id: string; email: string; name: string; role: Role };
const person = (n: number, name: string, role: Role, domain: string): Person => ({ id: uid(n), email: `${role}@${domain}`, name, role });
export const NORTHLINE = { id: uid(1), name: 'Northline IT Services', users: [
  person(11, 'Avery Cole', 'admin', 'northline.example'), person(12, 'Morgan Reyes', 'sponsor', 'northline.example'),
  person(13, 'Jordan Blake', 'reviewer', 'northline.example'), person(14, 'Casey Lin', 'operator', 'northline.example'),
  person(15, 'Riley Shaw', 'auditor', 'northline.example')] };
export const HARBOR = { id: uid(2), name: 'Harborview Managed Systems', users: [
  person(21, 'Quinn Ellis', 'sponsor', 'harborview.example'), person(22, 'Devon Hart', 'reviewer', 'harborview.example'),
  person(23, 'Sam Ortiz', 'operator', 'harborview.example'),
  person(24, 'Jamie Park', 'admin', 'harborview.example'), person(25, 'Drew Lane', 'auditor', 'harborview.example')] };
export const TENANTS = [NORTHLINE, HARBOR];
// Written by hand, not derived from the code under test.
export const EXPECTED_CASES = {
  [NORTHLINE.id]: { access: 5, device: 3, network: 4 },
  [HARBOR.id]: { access: 2, device: 4, network: 1 },
} as Record<string, Record<string, number>>;
export const POLICY = {
  allow: {
    'initiative.read': ['admin', 'sponsor', 'reviewer', 'operator', 'auditor'], 'initiative.create': ['sponsor'],
    'initiative.approve': ['reviewer', 'sponsor'], 'run.read': ['admin', 'sponsor', 'reviewer', 'operator', 'auditor'],
    'run.start': ['operator'], 'decision.read': ['admin', 'reviewer', 'auditor'],
    'membership.invite': ['admin'], 'membership.change': ['admin'], 'policy.draft': ['admin'], 'policy.activate': ['reviewer'],
    'data.read': ['admin', 'sponsor', 'reviewer', 'operator', 'auditor'], 'data.import': ['operator'], 'mapping.propose': ['operator'], 'mapping.approve': ['reviewer'],
    'agent.register': ['sponsor', 'operator'], 'agent.approve_risk': ['reviewer'], 'agent.activate': ['reviewer'],
    'document.read': ['admin', 'sponsor', 'reviewer', 'operator', 'auditor'], 'library.read': ['admin', 'reviewer', 'auditor'], 'document.manage': ['reviewer'],
    'model.read': ['admin', 'sponsor', 'reviewer', 'operator', 'auditor'], 'model.propose': ['operator'], 'model.approve': ['reviewer'], 'model.withdraw': ['admin', 'reviewer'], 'model.test': ['operator'], 'budget.set': ['sponsor'],
    'release.read': ['admin', 'sponsor', 'reviewer', 'operator', 'auditor'], 'release.propose': ['operator'], 'release.report': ['operator'], 'release.approve': ['reviewer'], 'release.turn_down': ['reviewer', 'operator'],
    'approval.read': ['admin', 'sponsor', 'reviewer', 'operator', 'auditor'], 'approval.decide': ['reviewer'],
    'case.triage': ['operator'], 'case.record_queue': ['operator'], 'tool.call': ['operator'], 'model.call': ['operator'],
    'investment.read': ['admin', 'sponsor', 'reviewer', 'operator', 'auditor'], 'investment.propose': ['sponsor'], 'investment.approve': ['reviewer'], 'investment.decide': ['sponsor'],
  },
  constraints: { approverMustDifferFromProposer: true, runRequiresApprovedInitiative: true },
};
const SUMMARY: Record<string, string> = { access: 'Cannot sign in after a password change', device: 'Laptop needs replacement', network: 'Intermittent VPN connection' };

export async function seed(connectionString: string, password: string) {
  const db = new pg.Client({ connectionString });
  await db.connect();
  try {
    await db.query('BEGIN');
    const hash = await hashPassword(password);
    for (const [t, org] of TENANTS.entries()) {
      await db.query('INSERT INTO organization VALUES ($1,$2) ON CONFLICT DO NOTHING', [org.id, org.name]);
      for (const u of org.users) {
        await db.query('INSERT INTO app_user (id,email,name,password_hash) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [u.id, u.email, u.name, hash]);
        await db.query('INSERT INTO membership (tenant_id,user_id,role) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [org.id, u.id, u.role]);
      }
      await db.query('INSERT INTO policy_version (tenant_id,version,rules,active) VALUES ($1,1,$2,true) ON CONFLICT DO NOTHING', [org.id, POLICY]);
      // The name each organization uses for itself in its exports.
      await db.query('INSERT INTO data_source VALUES ($1,$2) ON CONFLICT DO NOTHING', [org.id, org === NORTHLINE ? 'northline' : 'harborview']);
      let n = 0;
      for (const [category, count] of Object.entries(EXPECTED_CASES[org.id]!)) for (let i = 0; i < count; i++) {
        n++;
        await db.query('INSERT INTO service_case VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [uid(1000 * (t + 1) + n), org.id, `CASE-${String(n).padStart(3, '0')}`, category, SUMMARY[category]]);
      }
    }
    await db.query('COMMIT');
  } finally { await db.end(); }
}
