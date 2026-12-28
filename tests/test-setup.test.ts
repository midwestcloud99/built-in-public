// A test file that fails or hangs has to end, and say why. Each case is a file of its own, run the way scripts/test.ts runs the real ones.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { ROOT, waitFor } from '../scripts/local.ts';
import { findTests } from '../scripts/test-files.ts';

const dir = mkdtempSync(join(tmpdir(), 'platform-setup-')); after(() => rmSync(dir, { recursive: true, force: true }));
const HEAD = "import assert from 'node:assert/strict'; import test, { before } from 'node:test'; import { spawn } from 'node:child_process';\n";
let n = 0;
async function run(source: string, minutes: string, ...options: string[]) {
  const file = join(dir, `case-${++n}.test.ts`); writeFileSync(file, HEAD + source); return start(ROOT, minutes, ...options, file);
}
async function start(root: string, minutes: string, ...words: string[]) {
  const { NODE_TEST_CONTEXT: _, ...env } = process.env, began = Date.now(); let text = '';
  const p = spawn(process.execPath, ['--import', 'tsx', 'scripts/test.ts', ...words], { cwd: root, env: { ...env, TEST_FILE_MINUTES: minutes }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [p.stdout, p.stderr]) s.on('data', d => { text += d; });
  const code = await new Promise<number | null>(r => p.once('close', r)); return { code, text, seconds: (Date.now() - began) / 1000 };
}
const gone = (pid: string) => { try { process.kill(Number(pid), 0); return false; } catch { return true; } };

test('a failing assert.ok without a message says so at once, however long the file is', async () => {
  // Without test-setup.ts a file like this takes about a minute, and a longer one many.
  const filler = Array.from({ length: 12 }, (_, i) => `test('t${i}', () => { const a = [${Array.from({ length: 40 }, (_, k) => `{ x: ${k}, f: (q: number) => q + ${k} }`).join(', ')}]; assert.equal(a.length, 40); });`).join('\n');
  const r = await run(`${filler}\ntest('fails', () => { const found = ['a'].find(x => x === 'b'); assert.ok(found); });\ntest('and with a message', () => { assert.ok(0, 'my own words'); });`, '1');
  assert.equal(r.code, 1); assert.ok(r.seconds < 30, `${r.seconds} s`); assert.match(r.text, /Expected something true, but got undefined/); assert.match(r.text, /my own words/); assert.match(r.text, /case-1\.test\.ts:14:/, 'the stack names the line');
});
test('a file that hangs or is too busy to react is ended, with what it started', async () => {
  // The first has no handler and dies at the first signal, the second refuses to stop, the third no longer reacts. What each started ignores the first signal too, and has started something itself.
  for (const work of ['await new Promise(r => setInterval(r, 1e9, 0))', "process.on('SIGINT', () => {}); await new Promise(r => setInterval(r, 1e9, 0))", 'for (;;);']) {
    const r = await run(`test('hangs', async () => { const p = spawn('sh', ['-c', 'trap "" INT; sleep 300 & echo "started $$ $!."; wait'], { stdio: ['ignore', 'inherit', 'ignore'] }); await new Promise(r => setTimeout(r, 300)); ${work}; });`, '0.05');
    assert.equal(r.code, 1, r.text); assert.match(r.text, /still running after 0\.05 minutes, so it was ended: .*case-/); assert.ok(r.seconds < 40, `${r.seconds} s`);
    const [, ...pids] = /started (\d+) (\d+)\./.exec(r.text)!; await waitFor('what it started to be gone', async () => pids.every(gone));
  }
});
test('a setup that fails after its database has started stops the database and ends', async () => {
  const cases = [
    `import { openTestApi } from '${ROOT}tests/support.ts';\nbefore(async () => { await openTestApi({ api: async () => { throw Error('the api is broken'); } }); });`,
    // The saved password is no longer the right one, so the very first step after the start fails.
    `import { openStack } from '${ROOT}scripts/local.ts'; import { readFileSync, writeFileSync } from 'node:fs';
     before(async () => { const dir = '${dir}/data', f = dir + '/env.json', port = 20000 + Math.floor(Math.random() * 10000); await (await openStack(dir, port, 1)).stopDb(); writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, 'utf8')), owner: 'wrong' })); await openStack(dir, port, 1); });`];
  for (const [i, reason] of [/the api is broken/, /password authentication failed/].entries()) {
    const r = await run(`${cases[i]}\ntest('never runs', () => {});`, '2'); assert.equal(r.code, 1); assert.match(r.text, reason); assert.doesNotMatch(r.text, /still running/, 'it ended by itself'); assert.ok(r.seconds < 90, `${r.seconds} s`);
  }
});
test('a file that runs no test or stops half way does not pass', async () => {
  const one = "test('one', () => {});";
  for (const [source, says, ...options] of [['', /Ran no test: .*case-/], ["test.skip('later', () => {});", /Ran no test/], ["import { describe } from 'node:test'; test.todo('a'); test('b', { todo: true }, () => {}); test('c', t => { t.skip('not here'); }); test('d', t => { t.todo('not yet'); }); describe('e', () => { test.skip('f', () => {}); });", /Ran no test/], [one, /Ran no test/, '--test-name-pattern=nothing'], ['process.exit(0);', /Did not finish: .*case-/], [`${one} test('two', () => { process.exit(0); });`, /ended before its tests were finished, because something called process\.exit\(0\)[^]*Did not finish/], [`${one} setTimeout(() => process.exit(0), 200); test('two', () => new Promise(r => setTimeout(r, 5000)));`, /Did not finish/]] as [string, RegExp, ...string[]][]) {
    const r = await run(source, '1', ...options); assert.equal(r.code, 1, r.text); assert.match(r.text, says);
  }
  // Two guards. The file itself is reported as failed when something calls process.exit(0), and the run fails even if the file goes without a word.
  assert.match((await run(`${one} setTimeout(() => process.exit(0), 200); test('two', () => new Promise(r => setTimeout(r, 5000)));`, '1')).text, /^not ok \d+ - .*case-/m);
  const silent = await run(`${one} setTimeout(() => (process as any).reallyExit(0), 200); test('two', () => new Promise(r => setTimeout(r, 5000)));`, '1'); assert.doesNotMatch(silent.text, /^not ok/m); assert.match(silent.text, /Did not finish/); assert.equal(silent.code, 1);
  // The whole runner is ended by a signal after its last file, so nobody can say how that file did.
  // With the second, nothing is counted, as when the runner had no time to write down its count.
  for (const what of ["test('fails', () => assert.fail('it failed'))", "test.skip('later', () => {})"]) { const killed = await run(`${what}; process.on('exit', () => { process.kill(process.ppid, 'SIGKILL'); });`, '1'); assert.equal(killed.code, 1, killed.text); assert.match(killed.text, /The test runner was ended by SIGKILL/); assert.doesNotMatch(killed.text, /Ran no test: |Did not finish/); }
  for (const options of [[], ['--test-name-pattern=one'], ['--test-reporter=spec'], ['--test-reporter=tap', '--test-reporter-destination=stdout']]) { const r = await run(one, '1', ...options); assert.equal(r.code, 0, r.text); assert.doesNotMatch(r.text, /Ran no test|Did not finish/); }
});
test('the run stops before any test for a misnamed file or a wrong file name, and leaves .demo alone', async () => {
  // A small platform of its own: these scripts, and links to the rest.
  const root = join(dir, 'platform'), write = (f: string, source = "test('one', () => {});") => writeFileSync(join(root, f), HEAD + source); mkdirSync(join(root, 'scripts'), { recursive: true }); mkdirSync(join(root, '.demo'));
  for (const f of readdirSync(join(ROOT, 'scripts')).filter(f => f.includes('.'))) cpSync(join(ROOT, 'scripts', f), join(root, 'scripts', f)); for (const f of ['node_modules', 'packages', 'apps', 'fixtures', 'modules', 'package.json', 'tsconfig.json']) symlinkSync(join(ROOT, f), join(root, f));
  write('top.test.ts'); write('.demo/copy.test.ts', "test('of the demo', () => assert.fail());"); write('.demo/copy_test.ts');
  const good = await start(root, '1'); assert.equal(good.code, 0, good.text); assert.match(good.text, /^Test files: top\.test\.ts$/m);
  for (const wrong of ['people_test.ts', 'gone.test.ts', '4']) { const r = await start(root, '1', 'top.test.ts', wrong); assert.equal(r.code, 1); assert.match(r.text, new RegExp(`Not a test file: ${wrong}\\. `)); assert.doesNotMatch(r.text, /Test files:/); }
  write('people_test.ts'); for (const words of [[], ['top.test.ts']]) { const r = await start(root, '1', ...words); assert.equal(r.code, 1); assert.match(r.text, /would not be run, because of their names: people_test\.ts\./); assert.doesNotMatch(r.text, /Test files:/); }
});
test('a test under a name that is not run is reported', () => {
  const root = join(dir, 'tree'), uses = "import test from 'node:test';"; mkdirSync(join(root, 'deep/er'), { recursive: true }); mkdirSync(join(root, 'node_modules'));
  for (const f of ['top.test.ts', 'deep/er/a.spec.mjs', 'deep/a_test.ts', 'deep/er/b.Test.ts', 'c.tests.js', 'node_modules/x_test.js']) writeFileSync(join(root, f), uses); writeFileSync(join(root, 'deep/plain.ts'), "import { test } from './other.ts';");
  assert.deepEqual(findTests(root), { files: ['deep/er/a.spec.mjs', 'top.test.ts'], missed: ['c.tests.js', 'deep/a_test.ts', 'deep/er/b.Test.ts'] }); assert.deepEqual(findTests(ROOT).missed, []);
});
