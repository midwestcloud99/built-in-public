// The folder a platform keeps its data in, and how to find what is running for it. This file loads nothing else, because start.ts needs it at once.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** PLATFORM_DIR is for tests, which must not touch the data in .local. */
const USUAL = fileURLToPath(new URL('../.local', import.meta.url));
export const FOLDER = process.env.PLATFORM_DIR ?? USUAL;
/** The variables that together name an external PostgreSQL (external-config.ts, docs/HOSTING.md). They are here because reset.ts loads this file and nothing else. */
export const EXTERNAL_VARIABLES = ['PLATFORM_OWNER_DATABASE_URL', 'PLATFORM_API_DATABASE_URL', 'PLATFORM_WORKER_DATABASE_URL', 'PLATFORM_DEMO_PASSWORD'] as const;
/** For a command that works only with the database on this computer: why it does nothing now, or null. */
export function whyNotExternal(env: Record<string, string | undefined>, command: string, does: string): string | null {
  const set = EXTERNAL_VARIABLES.filter(n => env[n]?.trim());
  return set.length ? `${command} ${does}, and never touches an external one. Nothing was done, because ${set.join(', ')} ${set.length === 1 ? 'is' : 'are'} set.\nLeave ${set.length === 1 ? 'it' : 'them'} out to use this command. An external database is emptied with its own tools.` : null;
}
/** Why this cannot be a data folder, or null. A folder that does not exist yet is fine if it can be made. */
export function whyNotFolder(dir: string, variable = 'PLATFORM_DIR'): string | null {
  if (!dir.trim()) return `${variable} is empty. Name a folder in it, or leave it out to use the usual one.`;
  const path = resolve(dir), other = `Choose another folder in ${variable}.`;
  try { if (lstatSync(path).isSymbolicLink() && !existsSync(path)) return `${path} is a link to something that does not exist.\n${other}`; } catch { /* Not there yet. */ }
  let place = path; while (!existsSync(place) && dirname(place) !== place) place = dirname(place);
  try { if (!statSync(place).isDirectory()) return `${place} is not a folder.\n${other}`; accessSync(place, constants.W_OK | constants.X_OK); return null; }
  catch (e) { return `${place} cannot be used (${(e as NodeJS.ErrnoException).code}).\n${other}`; }
}
/** Stands for the folder in the command of every process of a platform. A number saved in a file proves nothing, because the system uses numbers again. A path does not always survive `ps`, which may replace accents. */
export function markOf(dir: string) {
  const real = (path: string): string => { try { return realpathSync(path); } catch { return dirname(path) === path ? path : join(real(dirname(path)), basename(path)); } };
  return `platform-${createHash('sha256').update(real(resolve(dir))).digest('hex').slice(0, 16)}`;
}

type Process = { pid: number; parent: number; age: string; args: string };
/** Everything that runs on this computer, or null if that cannot be seen. That is not the same as nothing: a list without this very process is no list. */
const processes = (): Process[] | null => {
  try {
    const all = execFileSync('ps', ['-A', '-ww', '-o', 'pid=,ppid=,etime=,args='], { encoding: 'utf8', maxBuffer: 1e8, stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').map(l => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)/.exec(l)).filter(m => m !== null).map(m => ({ pid: Number(m[1]), parent: Number(m[2]), age: m[3]!, args: m[4]! }));
    return all.some(p => p.pid === process.pid) ? all : null;
  } catch { return null; }
};
const read = (file: string) => { try { return readFileSync(file, 'utf8'); } catch { return ''; } };
const target = (link: string) => { try { return readlinkSync(link); } catch { return ''; } };

/** A list of processes shows only this computer, and in a container only that container. So each start writes down where it is, as far as the system says. After a restart of the same computer everything from before has ended. */
const startedOn = (dir: string) => join(dir, 'started-on');
const here = () => ({ computer: (id => id && createHash('sha256').update(id).digest('hex').slice(0, 16))(read('/etc/machine-id').trim()), boot: read('/proc/sys/kernel/random/boot_id').trim(), space: target('/proc/self/ns/pid') });
export const noteStart = (dir: string) => writeFileSync(startedOn(dir), JSON.stringify(here()), { mode: 0o600 });
/** For a start in data that was not stopped in order: until PostgreSQL has accepted it, nobody can know whose the lock file is. The result puts back what the last start wrote. */
export function forgetStart(dir: string) { const before = read(startedOn(dir)); writeFileSync(startedOn(dir), '', { mode: 0o600 }); return () => writeFileSync(startedOn(dir), before); }
/** Where the platform was last started. `here` only if that is proven: in this process space, or on this computer before its last restart. `unknown` if the note is missing, as in a folder from an earlier version, or cannot be read, or if this system does not say where it is. Not knowing is no proof. */
function lastStarted(dir: string): 'here' | 'elsewhere' | 'unknown' {
  let then: Partial<ReturnType<typeof here>> | null; try { then = JSON.parse(read(startedOn(dir))); } catch { return 'unknown'; }
  const now = here(), same = (key: keyof typeof now) => { const a = then?.[key], b = now[key]; return a && b ? a === b : null; };
  const boot = same('boot'), proof = boot === null ? null : same(boot ? 'space' : 'computer');
  return proof === null ? 'unknown' : proof ? 'here' : 'elsewhere';
}
/** What the file postmaster.pid says about who uses the data, or null if it is not there. `free`: the platform was last started here, and the number belongs to nobody, or proven to something that is no database. `alive`: that number is in use, so PostgreSQL will not start. */
function lockOf(dir: string, all: Process[] | null): { pid: number; alive: boolean; free: boolean; where: ReturnType<typeof lastStarted> } | null {
  const file = join(dir, 'pgdata/postmaster.pid'); if (!existsSync(file)) return null;
  // While it is being set up, PostgreSQL writes its number with a minus.
  const pid = Math.abs(Number(read(file).split('\n')[0])), known = Number.isInteger(pid) && pid > 0, where = lastStarted(dir), named = all?.find(p => p.pid === pid);
  const alive = known && (() => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ESRCH'; } })();
  // Threads have numbers too, which ps does not list. A database writes the number of its process, never that of a thread.
  const thread = Number(/^Tgid:\s*(\d+)/m.exec(known ? read(`/proc/${pid}/status`) : '')?.[1] ?? pid) !== pid;
  return { pid, alive, where, free: all !== null && known && where === 'here' && (named ? !named.args.includes('postgres') : !alive || thread) };
}
/** A part of a database that works in this folder, also if the main process has ended or it was started by something else. Seen only where /proc exists. */
const worksIn = (dir: string, all: Process[]) => all.find(p => p.args.includes('postgres') && target(`/proc/${p.pid}/cwd`) === join(realpathSync(dir), 'pgdata'));
const quoted = (path: string) => `'${path.replaceAll("'", "'\\''")}'`;
/** Why PostgreSQL will refuse this data because of the number in postmaster.pid, or null. After a restart of the computer that number can belong to any program. PostgreSQL's manual allows deleting the file only if it is certain that no database runs, so only then is that advised. */
export function whyLocked(dir: string): string | null {
  const all = processes(), lock = lockOf(dir, all); if (!lock?.alive || lock.pid === process.pid) return null; // PostgreSQL itself ignores the number of the process that starts it.
  const data = join(realpathSync(dir), 'pgdata'), user = all && worksIn(dir, all);
  // Then the numbers here say nothing. Even ending the program with that number would be wrong: PostgreSQL would start beside the other one.
  if (lock.where !== 'here') return `The database in ${data} was not stopped in order, or is still running. ${lock.where === 'elsewhere' ? 'The platform was last started in another container or on another computer, or before WSL was restarted.' : 'It is not known where the platform was last started, for example because that was an earlier version.'} Its file postmaster.pid names process ${lock.pid}. That number is in use here, so PostgreSQL does not start.\nFirst make sure that no other computer or container uses this folder, and that no database runs in it here. Starting two would damage the data. If you are certain, PostgreSQL's manual allows deleting that one file, postmaster.pid, and nothing else. Then start again. The data is kept.`;
  if (lock.free && !user) return `The database in ${data} was not stopped in order, for example because the computer was restarted. Its file postmaster.pid still names process ${lock.pid}. That number now belongs to another program, but PostgreSQL does not start while it is there.\nNo database uses this data, so that one file can go. The data is kept. To delete the file, run: rm ${quoted(join(data, 'postmaster.pid'))}\nThen start again.`;
  return `The database in ${data} cannot be started. Its file postmaster.pid names process ${lock.pid}, which is running${all ? '' : ', and the command ps does not work here'}, so it may be a database that is using this data.\nIf it is, stop it. If it is another program, end that program or restart the computer. Then start again. The data is kept.`;
}
const serves = (mark: string) => (p: Process) => ['apps/api/main.ts', 'apps/worker/main.ts'].some(file => p.args.trimEnd().endsWith(`${file} ${mark}`));
/** Whether the API and the worker of this folder have ended. False if that cannot be seen. */
export const servicesEnded = (dir: string) => { const all = processes(); return all !== null && !all.some(serves(markOf(dir))); };
/** What is running for this folder, in words for the person at the terminal, or null. It only looks. Every process it names is proven to belong to this folder. Null is no proof that nothing runs: before anything is deleted, deleteData() asks for that. */
export function whatRuns(dir: string): string | null {
  const mark = markOf(dir), all = processes() ?? [];
  const databases = all.filter(p => /(^|\/)postgres -D /.test(p.args) && p.args.includes(`-c cluster_name=${mark}`));
  // Its command says so, or a database of this folder is its child. Of two that start in the same moment, the one with the lower number goes on. Half a minute is ample for both to be loading.
  const platform = all.find(p => p.pid !== process.pid && (p.args.trimEnd().endsWith(`scripts/stack.ts ${mark}`) || p.args.includes('scripts/stack.ts') && databases.some(d => d.parent === p.pid)) && !(/^00:[0-2]\d$/.test(p.age) && p.pid > process.pid));
  if (platform) return `The platform is already running (process ${platform.pid}).\nTo stop it, press Ctrl+C in its terminal, or run: kill ${platform.pid}`;
  if (all.some(p => /(^|\/)initdb /.test(p.args) && p.args.includes(`--set=cluster_name=${mark}`))) return 'An earlier start was killed, and its database is still being set up. That ends by itself in a few seconds. Then start again.';
  const services = all.filter(serves(mark)), left = [...services, ...databases];
  // Asked to end, a database waits for everyone connected, so the worker can still save its call. With -INT it does not wait.
  return left.length ? `The platform is not running, but parts of an earlier one are (${left.length === 1 ? 'process' : 'processes'} ${left.map(p => p.pid).join(', ')}).\nTo stop them, run: kill ${services.length ? '' : '-INT '}${left.map(p => p.pid).join(' ')}\nThen start again. The data is kept.` : null;
}
/** Why the data in this folder must not be deleted now, or null if it is certain that nothing uses it. */
function whyInUse(dir: string): string | null {
  const all = processes(), place = realpathSync(dir);
  if (!all) return `Nothing was deleted from ${place}. The command ps does not work here, so it cannot be seen whether the platform is still running.`;
  const running = whatRuns(dir); if (running) return `${running}\nNothing was deleted.`;
  // A database that is not proven to be this platform's, or whose number cannot be read.
  const lock = lockOf(dir, all), user = worksIn(dir, all), pid = user?.pid ?? lock?.pid ?? 0, own = `delete ${join(place, 'pgdata')} yourself.`;
  if (lock?.where === 'unknown') return `Nothing was deleted from ${place}. Its database was not stopped in order, or is still running, and it is not known where the platform was last started, for example because that was an earlier version.\nMake sure that no other computer or container uses this folder, and that no database runs in it here. If that is certain, ${own}`;
  if (lock?.where === 'elsewhere') return `Nothing was deleted from ${place}. The platform was last started in another container or on another computer, or before WSL was restarted. It may still be running there.\nStop it there. If it is certain that it has ended, ${own}`;
  return !user && (!lock || lock.free) ? null : `Nothing was deleted from ${place}. ${pid > 0 ? `Process ${pid}` : 'A process that cannot be told'} may be a database that is using it.\nIf it is not, ${own}`;
}
/** The only way to delete data of a platform: it throws, with nothing changed, unless it is certain that nothing uses the folder. Says whether there was anything. `first` runs after that check and before the first file goes. */
export function deleteData(dir: string, names: readonly string[], first = () => {}): boolean {
  const there = names.map(n => join(dir, n)).filter(p => { try { return Boolean(lstatSync(p)); } catch { return false; } });
  const no = there.length ? whyInUse(dir) : null; if (no) throw Error(no);
  first(); for (const path of there) rmSync(path, { recursive: true, force: true }); return there.length > 0;
}

/** What `npm run db:reset` deletes. The second one is from an earlier version. The passwords go last, because they prove whose the rest is if this is cut short. */
const MADE = ['pgdata', 'platform.pid', 'database-unfinished', 'started-on', 'env.json'];
/** What can be in the small files. They can be empty after a power cut. */
const SMALL = { 'platform.pid': /^\d*\s*$/, 'database-unfinished': /^[\d:]*$/, 'started-on': /^(\{"computer":.*)?$/ };
/** Why these files cannot be proven to be a platform's, or null. At the usual place they are, also from before there were marks. A link there can lead anywhere. */
function whyNotOurs(dir: string): string | null {
  if (resolve(dir) === resolve(USUAL) && !(existsSync(USUAL) && lstatSync(USUAL).isSymbolicLink())) return null;
  const data = join(dir, 'pgdata'), keys = (() => { try { return Object.keys(JSON.parse(read(join(dir, 'env.json')))).sort().join(); } catch { return ''; } })();
  const strange = existsSync(join(dir, 'env.json')) && keys !== 'api,demoPassword,owner,worker' ? 'env.json' : existsSync(data) && !(statSync(data).isDirectory() && (!readdirSync(data).length || /^cluster_name = '?platform-[0-9a-f]{16}'?/m.test(read(join(data, 'postgresql.conf'))) || begunHere(dir) === true)) ? 'pgdata' : null;
  // The names of the small files prove nothing. They count only beside passwords or a database of the platform.
  const proven = !strange && (existsSync(join(dir, 'env.json')) || existsSync(data) && readdirSync(data).length > 0);
  const small = strange ?? Object.entries(SMALL).find(([name, form]) => { const f = join(dir, name); try { return !(lstatSync(f).isFile() && proven && form.test(readFileSync(f, 'utf8'))); } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ENOENT'; } })?.[0];
  return small ? `${join(realpathSync(dir), small)} was not made by this platform, as far as can be told.` : null;
}
/** Deletes the platform's own files in this folder, and the folder if nothing else is in it. Returns what to say. Throws, with nothing changed, if it must not. */
export function reset(dir: string): string {
  const no = whyNotFolder(dir); if (no) throw Error(no);
  if (!existsSync(dir)) return `There is no local data: ${resolve(dir)} does not exist.`;
  const place = realpathSync(dir), strange = whyNotOurs(dir); if (strange) throw Error(`Nothing was deleted. ${strange}\nIf you want it gone, delete it yourself.`);
  const some = deleteData(dir, MADE);
  if (!lstatSync(resolve(dir)).isSymbolicLink() && !readdirSync(dir).length) rmdirSync(dir);
  return some ? `Local data removed from ${place}. The next start creates a fresh database.` : `There was no local data in ${place}.`;
}

/** There while the database is being set up for the first time. If it is still there at the next start, that was cut short. */
export const unfinishedFile = (dir: string) => join(dir, 'database-unfinished');
/** Which folder the setting up is about. Another one put in its place has another number. */
export const numberOf = (data: string) => { const { dev, ino } = statSync(data); return `${dev}:${ino}`; };
/** Whether the database here is the one whose setting up was begun: 'unknown' for a file of an earlier version, which does not say. False if there is no such file, if the database was replaced, or if it holds a database of its own, which one that was never finished cannot. */
function begunHere(dir: string): boolean | 'unknown' {
  const data = join(dir, 'pgdata'); if (!existsSync(unfinishedFile(dir)) || !existsSync(data)) return false;
  try { if (readdirSync(join(data, 'base')).some(n => Number(n) >= 16384)) return false; } catch { /* Not that far yet. */ }
  const said = read(unfinishedFile(dir)).trim(); return said ? said === numberOf(data) : 'unknown';
}
/** Why the database folder cannot be used and what to do, or null. It deletes nothing. */
export function whatIsUnfinished(dir: string): string | null {
  const data = join(dir, 'pgdata'), begun = begunHere(dir);
  // base/5 is the database named postgres, which is made last.
  if (!existsSync(data) || !readdirSync(data).length || !begun && ['PG_VERSION', 'global/pg_control', 'base/5'].every(f => existsSync(join(data, f)))) return null;
  const where = process.env.PLATFORM_DIR ? `PLATFORM_DIR=${quoted(dir)} ` : '', strange = whyNotOurs(dir);
  return `The database in ${data} is incomplete.${begun === true ? ' Its first start was cut short, so it holds no data yet.' : ''}\n${strange ? `${strange} Move it away, or choose another folder in PLATFORM_DIR.` : `To delete it and begin again, run: ${where}npm run db:reset`}\nThen start again.`;
}
