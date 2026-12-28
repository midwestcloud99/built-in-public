// Starts the platform (stack.ts) and passes on the wish to stop it, from npm, tsx, a terminal or a signal.
// The platform runs in a process group of its own. Otherwise Ctrl+C would also reach the database and the worker directly, and end them in the middle of a call.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { STOP_MS } from '../packages/module-kit/limits.ts';
import { FOLDER, markOf, servicesEnded, whyNotFolder } from './folder.ts';

// Nobody may be reading any more, such as after `npm start | head`. That must not end this process before it has stopped the rest.
for (const out of [process.stdout, process.stderr]) out.on('error', () => {});
const no = whyNotFolder(FOLDER); if (no) { console.error(`\n${no}\n`); process.exit(1); }
let platform: ChildProcess | undefined, stopping = false;
/** Closing the channel is what stops the platform. It also closes if this process is killed, so nothing is left running. stack.ts sees it even if it closed while stack.ts was still loading. */
const stop = () => {
  stopping = true;
  if (platform?.connected) platform.disconnect();
  else platform?.kill('SIGTERM'); // A later signal. It ends a platform that is still loading, and changes nothing in one that is already stopping.
};
// Before the platform is started, so that no signal can end this process unseen in between.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, stop);

/** npm may end on a signal without passing it on, which would leave the platform running unseen. So its process is watched. `gone` if npm started this and has already ended. */
function npmAbove(): number | 'gone' | null {
  // A terminal opened from another npm command has that command's variables. They say nothing about this one.
  const { npm_lifecycle_event: event, npm_lifecycle_script: script = '' } = process.env;
  if (!script.includes('scripts/start.ts') && !(event === 'npx' && script === 'tsx')) return null;
  try {
    const all = new Map(execFileSync('ps', ['-A', '-o', 'pid=,ppid=,args='], { encoding: 'utf8', maxBuffer: 1e8 }).split('\n').map(l => /^\s*(\d+)\s+(\d+)\s+(.*)/.exec(l)).filter(m => m !== null).map(m => [Number(m[1]), { parent: Number(m[2]), args: m[3]! }]));
    for (let pid = process.ppid; pid > 0; pid = all.get(pid)?.parent ?? 0) if (/^(npm|npx) |np[mx](-cli\.js)? /.test(all.get(pid)?.args ?? '')) return pid;
    // Other package managers set the same variables but another name, and are not recognized above.
    return all.has(process.pid) && process.env.npm_config_user_agent?.startsWith('npm/') ? 'gone' : null;
  } catch { return null; /* Without ps, npm is not watched. */ }
}
const npm = npmAbove();
if (npm === 'gone') { console.error('npm ended before the platform started, so it was not started.'); process.exit(1); }
if (npm) setInterval(() => { try { process.kill(npm, 0); } catch { stop(); } }, 300).unref();

platform = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('stack.ts', import.meta.url)), markOf(FOLDER)], { detached: true, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
platform.once('exit', async code => {
  // If stack.ts was killed, the database, API and worker are still there. Everything in this group was started by the stack.ts started above.
  const group = -platform!.pid!, send = (signal: NodeJS.Signals | 0) => { try { return process.kill(group, signal); } catch { return false; /* Nobody is left. */ } };
  const gone = async (seconds: number) => { for (const end = performance.now() + seconds * 1000; performance.now() < end; await new Promise(r => setTimeout(r, 50))) if (!send(0)) return true; return !send(0); };
  // After an orderly end only a helper of tsx can be left, and it ends by itself a moment later.
  if (!await gone(code === null ? 0 : 1)) {
    console.error('The platform process ended early. Stopping its database, API and worker.');
    send('SIGTERM'); // The worker saves its call first. The database waits for everyone connected to it.
    for (const end = performance.now() + STOP_MS; performance.now() < end && send(0) && !servicesEnded(FOLDER);) await gone(0.4);
    send('SIGINT'); // Now the database need not wait any longer.
    if (!await gone(15)) send('SIGQUIT'); // One that was never finished cannot even stop in order. This ends it at once. A good one repairs itself at the next start.
    if (!await gone(10)) console.error(`Some of it is still running. To see it: pgrep -l -g ${-group}`);
  }
  process.exit(code ?? (stopping ? 0 : 1));
});
