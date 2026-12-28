// The platform against an external PostgreSQL: nothing is started or stopped here but the API and the worker. See external-config.ts and docs/HOSTING.md.
import pg from 'pg';
import { seed } from '../fixtures/seed.ts';
import { migrate } from '../packages/persistence/index.ts';
import { EXTERNAL, type External, hide } from './external-config.ts';
import { NotStarted, startService } from './local.ts';

/**
 * The same as openStack() gives, without a database of its own. The two roles are checked before anything is written: one that is a superuser, may bypass row-level security, or owns a
 * table is not held by the rules that keep the organizations apart. Their passwords are given and never set here. Throws NotStarted, in words that hold no address and no password.
 */
export async function openExternal(x: External, apiPort: number, mark: string) {
  const plain = (e: unknown) => hide(String((e as Error | undefined)?.message || e), x.secrets);
  const ask = async <T>(variable: string, url: string, text: string) => {
    const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 20_000 }); c.on('error', () => {});
    try { await c.connect(); return (await c.query(text)).rows as T[]; }
    catch (e) { throw new NotStarted(`The external database cannot be used through ${variable}. It says: ${plain(e)}`); }
    finally { await c.end().catch(() => {}); }
  };
  type Role = { name: string; super: boolean; bypass: boolean; owns: number };
  const ROLE = `SELECT current_user AS name, r.rolsuper AS super, r.rolbypassrls AS bypass, (SELECT count(*)::int FROM pg_class c WHERE c.relowner = r.oid AND c.relkind IN ('r', 'p')) AS owns FROM pg_roles r WHERE r.rolname = current_user`;
  const checkRoles = async () => {
    for (const [what, variable, url] of [['API', EXTERNAL.api, x.api], ['worker', EXTERNAL.worker, x.worker]] as const) {
      const [role] = await ask<Role>(variable, url, ROLE), why = !role ? 'could not be looked up' : role.super ? 'is a superuser' : role.bypass ? 'may bypass row-level security (BYPASSRLS)' : role.owns ? 'owns tables, and the owner of a table is not held by its row-level security' : null;
      if (why) throw new NotStarted(`The platform was not started. The role of the ${what}, in ${variable}, ${why}.\nRow-level security is what keeps one organization from reading another's records, so that role must be an ordinary one: NOSUPERUSER NOBYPASSRLS, owning nothing. Nothing was changed.`);
    }
  };
  await checkRoles();
  // Through the owner's address. migrate() holds a lock for its whole session, so that address must lead straight to the database and not through a connection pool.
  const migrated = await migrate(x.owner).catch(e => { throw new NotStarted(`The external database could not be brought up to date through ${EXTERNAL.owner}. It says: ${plain(e)}`); });
  await seed(x.owner, x.demoPassword).catch(e => { throw new NotStarted(`The synthetic organizations could not be written through ${EXTERNAL.owner}. It says: ${plain(e)}`); });
  await checkRoles(); // Again, now that the tables are there.
  return {
    ownerUrl: x.owner, apiUrl: x.api, workerUrl: x.worker, demoPassword: x.demoPassword, base: `http://127.0.0.1:${apiPort}`, migrated,
    // Each process receives only its own database credential, in its environment and nowhere else.
    startApi: () => startService('apps/api/main.ts', mark, { API_DATABASE_URL: x.api, PLATFORM_PORT: String(apiPort), ...(process.env.PLATFORM_OPEN ? { PLATFORM_OPEN: process.env.PLATFORM_OPEN } : {}), ...(process.env.PLATFORM_WEB ? { PLATFORM_WEB: process.env.PLATFORM_WEB } : {}) }),
    startWorker: (env: Record<string, string> = {}) => startService('apps/worker/main.ts', mark, { WORKER_DATABASE_URL: x.worker, ...env }),
    /** The database is not ours to stop. */
    stopDb: async () => {},
  };
}
