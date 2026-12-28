// The demo's own data folder. A folder is used, and emptied, only if this file made it and says so inside.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { CONTRACT_VERSION } from '../../packages/contracts/index.ts';
import { deleteData, whatIsUnfinished, whatRuns, whyNotFolder } from '../folder.ts';
import { ROOT } from '../local.ts';

const MADE = 'enterprise-ai-platform demo', MARKER = 'demo.json';
export const LOG = 'platform.log';
const OURS = ['pgdata', 'database-unfinished', 'started-on', 'env.json', 'build', LOG];
export const DEMO_PORTS = { api: 4320, db: 54339 };
type Marker = { made: string; state: 'preparing' | 'ready'; contract: string };

/** The real place of a path, also if the end of it does not exist yet. */
const real = (path: string): string => existsSync(path) ? realpathSync(path) : dirname(path) === path ? path : join(real(dirname(path)), basename(path));
const overlaps = (a: string, b: string) => a === b || a.startsWith(b + sep) || b.startsWith(a + sep);

export type Demo = { dir: string; /** The story is already in it. */ ready: boolean; /** Prepared by a version with another contract. */ older: boolean; finished: () => void };
/** Throws, with nothing changed, if the folder is not the demo's or is in use. Otherwise it holds the finished story or nothing. */
export async function openDemo({ dir: wanted, again, why }: { dir: string; again: boolean; /** Why the platform cannot start in this folder now, or null. */ why: (dir: string) => Promise<string | null> }): Promise<Demo> {
  const no = whyNotFolder(wanted, 'PLATFORM_DEMO_DIR'); if (no) throw Error(no);
  const dir = resolve(wanted), normal = [join(ROOT, '.local'), ...(process.env.PLATFORM_DIR ? [resolve(process.env.PLATFORM_DIR)] : [])];
  if (normal.some(n => overlaps(real(dir), real(n)))) throw Error(`${dir} belongs to the normal local platform. The demo never uses it. Choose another folder in PLATFORM_DEMO_DIR.`);
  const file = join(dir, MARKER), write = (state: Marker['state']) => writeFileSync(file, JSON.stringify({ made: MADE, state, contract: CONTRACT_VERSION } satisfies Marker, null, 2), { mode: 0o600 });
  let marker: Marker | null = null;
  if (existsSync(dir) && readdirSync(dir).length) {
    try { marker = JSON.parse(readFileSync(file, 'utf8')); } catch { /* No marker, or not ours. */ }
    if (marker?.made !== MADE) throw Error(`${dir} holds something this command did not make, so it was left alone. Move it, or choose another folder in PLATFORM_DEMO_DIR.`);
  }
  const goingOn = whatRuns(dir); if (goingOn) throw Error(goingOn);
  // The demo clears up a database whose first start was cut short, because it holds nothing. The advice for the normal platform, npm run db:reset, would delete the data of that one.
  const unfinished = whatIsUnfinished(dir) !== null;
  if (unfinished) deleteData(dir, ['pgdata', 'database-unfinished'], () => write('preparing'));
  const problem = await why(dir); if (problem) throw Error(problem);
  const ready = marker?.state === 'ready' && !again && !unfinished;
  if (!ready) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    deleteData(dir, OURS, () => write('preparing')); // Written first, so that whatever is interrupted is still known as the demo's.
  }
  return { dir, ready, older: ready && marker!.contract !== CONTRACT_VERSION, finished: () => write('ready') };
}
