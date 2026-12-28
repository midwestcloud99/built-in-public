// Runs every *.test.* and *.spec.* file in the platform, so a new folder cannot be skipped by accident. `npm test -- tests/people.test.ts` runs only the files it names, in the same way.
// Any option goes to the test runner, such as --test-concurrency=2 on a busy computer.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { EXTERNAL_NAMES } from './external-config.ts';
import { ROOT } from './local.ts';
import { findTests, isTest } from './test-files.ts';

function stop(message: string): never { console.error(message); process.exit(1); }
const words = process.argv.slice(2), options = words.filter(w => w.startsWith('-')), named = words.filter(w => !w.startsWith('-')), { files: all, missed } = findTests(ROOT);
const wrong = named.filter(f => !isTest(f) || !existsSync(resolve(ROOT, f)));
if (wrong.length) stop(`Not a test file: ${wrong.join(', ')}. A test file is named like people.test.ts. Give an option its value with "=".`);
if (missed.length) stop(`These use Node's test runner but would not be run, because of their names: ${missed.join(', ')}. Name them like people.test.ts.`);
const files = named.length ? named : all;
console.log(`Test files: ${files.join(', ')}`);
// Tests start the platform with this environment. None of them may reach an external database that happens to be configured in this terminal.
const env = { ...process.env }, dropped = EXTERNAL_NAMES.filter(n => env[n] !== undefined); for (const n of dropped) delete env[n];
if (dropped.length) console.log(`Not passed on to the tests: ${dropped.join(', ')}`);

// Node counts a file as passed if it ends without an error, even if it is empty or stops half way. So each file writes its name down at its very end (test-setup.ts), and the tests that ran are counted (test-count.mjs).
const dir = mkdtempSync(join(tmpdir(), 'platform-ran-')), ended = join(dir, 'ended'), counted = join(dir, 'counted'); for (const f of [ended, counted]) writeFileSync(f, '');
// Node wants a destination for each reporter once there are two.
const given = options.filter(o => o.startsWith('--test-reporter=')), shown = given.length ? [] : [`--test-reporter=${process.stdout.isTTY ? 'spec' : 'tap'}`], places = Math.max(given.length, 1) - options.filter(o => o.startsWith('--test-reporter-destination=')).length;
const reporters = [...shown, ...Array.from({ length: Math.max(places, 0) }, () => '--test-reporter-destination=stdout'), '--test-reporter=./scripts/test-count.mjs', `--test-reporter-destination=${counted}`];
const { status, signal } = spawnSync(process.execPath, ['--import', 'tsx', '--import', './scripts/test-setup.ts', '--test', ...options, ...reporters, ...files], { cwd: ROOT, stdio: 'inherit', env: { ...env, TEST_ENDED: ended } });
const lines = (f: string) => new Set(readFileSync(f, 'utf8').split('\n')), done = lines(ended), ran = lines(counted); rmSync(dir, { recursive: true, force: true });
const unfinished = files.filter(f => !done.has(resolve(ROOT, f))), empty = files.filter(f => done.has(resolve(ROOT, f)) && !ran.has(resolve(ROOT, f)));
// With a pattern most files have no test to run. Then only finding none at all is a mistake.
const some = options.some(o => /^--test-(name-pattern|only)/.test(o)), idle = some && empty.length < files.length ? [] : empty;
if (status === null) console.error(`The test runner was ended by ${signal ?? 'an error'}, so its result is not known.`);
if (unfinished.length) console.error(`Did not finish: ${unfinished.join(', ')}`);
// A runner that was ended may not have written down what it counted.
if (idle.length && status !== null) console.error(`Ran no test: ${idle.join(', ')}`);
process.exit((status ?? 1) || (unfinished.length || idle.length ? 1 : 0));
