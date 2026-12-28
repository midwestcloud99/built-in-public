// `npm run demo`: starts the platform with scripts/start.ts, as npm start does, but with a folder and ports of its own, and tells the story in it once. `--again` starts it from the beginning.
// The story is a client of the API like any other. The platform does not know that it is a demo.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { fstatSync, openSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { NORTHLINE } from '../../fixtures/seed.ts';
import { whyNotExternal } from '../external-config.ts';
import { ROOT, waitFor, whyNotStart } from '../local.ts';
import { DEMO_PORTS, LOG, openDemo } from './folder.ts';
import { run } from './commit.ts';
import { tell } from './story.ts';

// The database library, which comes with local.ts, listens for these too. It would end this process before the platform has stopped, and print a warning about a database this process never had.
for (const event of ['SIGINT', 'SIGTERM', 'SIGHUP', 'exit']) process.removeAllListeners(event);

let platform: ChildProcess | undefined, stopping = false, over = false;
const stop = () => { if (!stopping && !over) platform?.kill('SIGTERM'); stopping = true; };
// Nobody may be reading any more, such as after `npm run demo | head`. Then nobody sees that the demo runs, so it stops.
process.stdout.on('error', stop); process.stderr.on('error', () => {});
// Only writing shows that. So a pipe gets a carriage return every second, which changes nothing on a screen.
const kind = fstatSync(1); if (kind.isFIFO() || kind.isSocket()) setInterval(() => { process.stdout.write('\r'); }, 1000).unref();

const again = process.argv.includes('--again') || process.env.npm_config_again === 'true', dir = process.env.PLATFORM_DEMO_DIR ?? join(ROOT, '.demo');
const port = Number(process.env.PLATFORM_PORT ?? DEMO_PORTS.api), db = Number(process.env.PLATFORM_DB_PORT ?? DEMO_PORTS.db), base = `http://127.0.0.1:${port}`;
const refuse = (e: Error): never => { console.error(`\n${e.message}\n`); process.exit(1); };
// The demo tells its story in a database of its own, which it may empty. It would pass these on to the platform it starts.
{ const no = whyNotExternal(process.env, 'npm run demo', 'tells its story in a database of its own on this computer'); if (no) refuse(Error(no)); }
/** npm may be killed without passing it on, which would leave the demo running unseen. It is this process's parent, because package.json starts this with exec. */
const npm = process.env.npm_lifecycle_script?.includes('scripts/demo/main.ts') ? process.ppid : null;
if (npm) { let args = 'npm'; try { args = execFileSync('ps', ['-o', 'args=', '-p', String(npm)], { encoding: 'utf8' }); } catch { /* Without ps, it is taken to be there. */ } if (!/npm/.test(args) && process.env.npm_config_user_agent?.startsWith('npm/')) refuse(Error('npm ended before the demo started, so it was not started.')); }
const demo = await openDemo({ dir, again, why: async d => (await whyNotStart(d, db, port))?.replace('npm start', 'npm run demo') ?? null }).catch(refuse);
console.log(demo.ready ? 'Starting the demo as it was left.' : 'Preparing the demo from the beginning. It usually takes less than a minute.');

// Pages of its own, so that neither this nor a platform started with npm start replaces the files the other one is serving. So another build at the same moment does no harm, and Vite's lock against that is passed over.
// The old ones are deleted here and not by Vite, which would follow a link and empty the folder behind it.
rmSync(join(demo.dir, 'build'), { recursive: true, force: true });
const web = join(demo.dir, 'build/web'), built = await run(join(ROOT, 'node_modules/.bin/vite'), ['build', 'apps/web', '--outDir', web, '--bypass-lock'], ROOT);
if (!built.ok) refuse(Error(`The pages could not be built, so the demo was not started. To see why: npm run build`));
if (stopping) process.exit(0);

// A group of its own, so that Ctrl+C reaches it once, from here. What it prints goes to a file: it names every account, and the lines of this command would be lost among it.
const log = openSync(join(demo.dir, LOG), 'a', 0o600);
platform = spawn(process.execPath, ['--import', 'tsx', '--import', './scripts/demo/with-demo.ts', 'scripts/start.ts'], { cwd: ROOT, env: { ...process.env, PLATFORM_DIR: demo.dir, PLATFORM_WEB: web, PLATFORM_PORT: String(port), PLATFORM_DB_PORT: String(db) }, detached: true, stdio: ['ignore', log, log, 'ipc'] });
const ended = new Promise<void>(r => platform!.once('exit', () => { over = true; r(); }));
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, stop);
if (npm) setInterval(() => { if (process.ppid !== npm) stop(); }, 300).unref();
void ended.then(() => { if (!stopping) console.error(`The platform stopped unexpectedly. What it reported is in ${join(demo.dir, LOG)}.`); process.exit(stopping && !process.exitCode ? 0 : 1); });

try {
  await waitFor('the platform to start', async () => stopping || over || (await fetch(`${base}/api/v1/health`, { headers: { connection: 'close' } })).ok, 60_000);
  const password: string = stopping || over ? '' : JSON.parse(readFileSync(join(demo.dir, 'env.json'), 'utf8')).demoPassword;
  // If this is interrupted, the next start begins again.
  if (!demo.ready && !stopping && !over) { await tell({ base, password, dir: demo.dir }); demo.finished(); }
  if (!stopping && !over) {
    if (demo.older) console.log('\nThis demo was prepared by another version. To prepare it with this one: npm run demo -- --again');
    console.log(`\nThe demo is running at ${base}\nPassword for everyone: ${password}\n${NORTHLINE.users.map(u => `  ${u.email.padEnd(30)}${u.name}, ${u.role}`).join('\n')}`);
    console.log('\nWhat to click and say is in docs/DEMO.md. Everything is fictional, the model is simulated, and it all runs on this computer.\nPress Ctrl+C to stop. To start again from the beginning: npm run demo -- --again');
  }
} catch (e) {
  if (!stopping && !over) { console.error(`The demo could not be prepared: ${(e as Error).message}\nWhat the platform reported is in ${join(demo.dir, LOG)}.`); process.exitCode = 1; stop(); }
}
