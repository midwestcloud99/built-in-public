// Loaded into every test file before anything else, so a test that fails always ends, and says why. See scripts/test.ts.
import assert from 'node:assert';
import { appendFileSync, writeSync } from 'node:fs';
import { inspect } from 'node:util';
import { Worker } from 'node:worker_threads';

/**
 * assert.ok(value) without a message makes Node look up the words of the call in the source. The compiled file that runs here is one long line, so Node looks in the wrong place of the
 * file on disk and parses it again and again, a line longer each time. That takes minutes. This gives a message at once. The stack still names the right line.
 */
const plainOk: (value: unknown, message?: string | Error) => void = (value, message) => {
  if (value) return;
  if (message instanceof Error) throw message;
  throw new assert.AssertionError({ message: message ?? `Expected something true, but got ${inspect(value, { depth: 1, maxStringLength: 200 })}. The first line of the stack says where`, actual: value, expected: true, operator: '==', stackStartFn: plainOk });
};
(assert as { ok: unknown }).ok = plainOk; (assert.strict as { ok: unknown }).ok = plainOk;

if (process.env.NODE_TEST_CONTEXT) {
  // The file writes its name down only if it came to its own end. `beforeExit` does not happen when something calls process.exit().
  let finished = false; process.once('beforeExit', () => { finished = true; });
  process.on('exit', code => {
    if (finished) { if (process.env.TEST_ENDED) appendFileSync(process.env.TEST_ENDED, `${process.argv[1]}\n`); return; }
    writeSync(2, `This test file ended before its tests were finished, because something called process.exit(${code}): ${process.argv[1]}\n`); process.exitCode = code || 1;
  });
  limit(Number(process.env.TEST_FILE_MINUTES ?? 20));
}

/**
 * One test file may take this long. The slowest takes a few minutes. The limit is kept by a second thread, because a file that is busy no longer reacts to anything, not even to being asked to stop.
 * The file and everything it started are asked to stop, such as a database, and ended ten seconds later. A separate program does that, because this thread may be gone by then.
 */
function limit(minutes: number) {
  new Worker(`
  const { minutes, pid, file } = require('node:worker_threads').workerData, { execFileSync, spawn } = require('node:child_process'), { writeSync } = require('node:fs');
  setTimeout(() => {
    writeSync(2, 'This test file was still running after ' + minutes + ' minutes, so it was ended: ' + file + '\\n');
    const all = [pid]; try { const rows = execFileSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\\n').map(l => l.trim().split(/ +/).map(Number)); for (const p of all) all.push(...rows.filter(r => r[1] === p).map(r => r[0])); } catch {}
    spawn('sh', ['-c', 'for p in "$@"; do kill -INT "$p"; done; sleep 10; for p in "$@"; do kill -KILL "$p"; done', 'sh', ...all.reverse().map(String)], { detached: true, stdio: 'ignore' }).unref();
  }, minutes * 60_000);`, { eval: true, workerData: { minutes, pid: process.pid, file: process.argv[1] } }).unref(); // It does not keep a finished file waiting.
}
