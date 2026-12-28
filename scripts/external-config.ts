// An external PostgreSQL instead of the one this computer runs in a folder. It is chosen only by environment variables, and all of them must be there.
// It never prints a value it was given. The names of the variables are in folder.ts, which reset.ts loads alone.
import { EXTERNAL_VARIABLES, whyNotExternal } from './folder.ts';

const [owner, api, worker, demoPassword] = EXTERNAL_VARIABLES;
export const EXTERNAL = { owner, api, worker, demoPassword } as const;
export const EXTERNAL_NAMES = EXTERNAL_VARIABLES;
export { whyNotExternal };
/** `local`: every address is on this computer. `secrets`: every string that must not reach a screen, a log or a file. */
export type External = { owner: string; api: string; worker: string; demoPassword: string; local: boolean; secrets: string[] };
/** Said in plain words to the person starting the platform. It names variables, never their values. */
export class Refused extends Error {}

const LOCAL = ['localhost', '127.0.0.1', '[::1]'];
/** The address as it is passed on, with the certificate check stated outright. Throws Refused. */
function address(name: string, value: string): { url: string; user: string; database: string; local: boolean; password: string } {
  let u: URL; try { u = new URL(value); } catch { throw new Refused(`${name} is not an address like postgresql://role:password@host/database.`); }
  if (!['postgres:', 'postgresql:'].includes(u.protocol) || !u.username || !u.password || !u.hostname || u.pathname.length < 2) throw new Refused(`${name} must be an address like postgresql://role:password@host/database, with a role, its password, a host and a database.`);
  // These would send the connection somewhere other than the host that was checked here.
  for (const p of ['host', 'hostaddr']) if (u.searchParams.has(p)) throw new Refused(`${name} names its host a second time, in the parameter ${p}. Name it once, before the database.`);
  const local = LOCAL.includes(u.hostname), mode = u.searchParams.get('sslmode');
  // node-postgres reads require and verify-ca as verify-full today, and warns that a later version will stop checking the certificate for them. With uselibpqcompat it already does not check it.
  if (u.searchParams.has('uselibpqcompat')) throw new Refused(`${name} sets uselibpqcompat, which lets sslmode=require accept any certificate. Leave it out.`);
  if (mode === 'require' || mode === 'verify-ca') u.searchParams.set('sslmode', 'verify-full');
  if (!local && u.searchParams.get('sslmode') !== 'verify-full') throw new Refused(`${name} leads to another computer, so the connection must be encrypted and the certificate checked. Add sslmode=require or sslmode=verify-full to it. Both are read as verify-full.`);
  return { url: u.toString(), user: decodeURIComponent(u.username), database: u.pathname, local, password: u.password };
}

/** Null if no external database is asked for. Throws Refused if only part of it is, or if an address cannot be used. */
export function externalOf(env: Record<string, string | undefined>): External | null {
  const given = EXTERNAL_NAMES.filter(n => env[n]?.trim()), missing = EXTERNAL_NAMES.filter(n => !given.includes(n));
  if (!given.length) return null;
  if (missing.length) throw new Refused(`An external database is used only when all four of these are set: ${EXTERNAL_NAMES.join(', ')}.\nNot set: ${missing.join(', ')}.\nSet them all, or none of them to use the database on this computer.`);
  const demoPassword = env[EXTERNAL.demoPassword]!;
  if (demoPassword.length < 12 || demoPassword !== demoPassword.trim()) throw new Refused(`${EXTERNAL.demoPassword} must be at least 12 characters, with no space at either end.`);
  const [owner, api, worker] = ([EXTERNAL.owner, EXTERNAL.api, EXTERNAL.worker] as const).map(n => address(n, env[n]!.trim())) as [ReturnType<typeof address>, ReturnType<typeof address>, ReturnType<typeof address>];
  // The API and the worker are held by row-level security only as roles of their own. The owner of the tables is not held by it.
  if (new Set([owner.user, api.user, worker.user]).size < 3) throw new Refused(`${EXTERNAL.owner}, ${EXTERNAL.api} and ${EXTERNAL.worker} must each name a role of its own. Two of them name the same one.`);
  if (new Set([owner.database, api.database, worker.database]).size > 1) throw new Refused(`${EXTERNAL.owner}, ${EXTERNAL.api} and ${EXTERNAL.worker} must name the same database.`);
  const parts = [owner, api, worker].flatMap(a => [a.url, a.password, decodeURIComponent(a.password)]);
  return { owner: owner.url, api: api.url, worker: worker.url, demoPassword, local: owner.local && api.local && worker.local,
    secrets: [...new Set([...[EXTERNAL.owner, EXTERNAL.api, EXTERNAL.worker].map(n => env[n]!.trim()), ...parts, demoPassword])].sort((a, b) => b.length - a.length) };
}
/** The text without anything that was given in confidence. */
export const hide = (text: string, secrets: readonly string[]) => secrets.reduce((t, s) => t.replaceAll(s, '[hidden]'), text);
