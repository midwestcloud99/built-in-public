// The checks behind the release each company of the demo is given: run here, once, on the commit this folder is in. A release deploys nothing.
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Checked } from '../fixtures/seed-markets.ts';
import { ROOT } from './local.ts';

const TESTED = 'tests/policy.test.ts';
let once: Promise<Checked | null> | undefined;
/**
 * Null for a copy without a git history of its own, which has no commit to name, and when the platform is told to stop meanwhile: `stop` ends every check at once, so none outlives the platform.
 * The trial build goes to a folder of its own and not to the platform's, which may be deleted while a check still runs.
 */
export const checked = (stop: AbortSignal) => once ??= (async () => {
  const { NODE_TEST_CONTEXT: _, GIT_DIR: __, GIT_WORK_TREE: ___, ...env } = process.env;
  const run = (command: string, args: string[]) => new Promise<{ ok: boolean; text: string }>(done => execFile(command, args, { cwd: ROOT, env, maxBuffer: 1e8, signal: stop }, (e, stdout) => done({ ok: !e, text: stdout })));
  // A copy without its history can lie inside another repository, and git would then answer with a commit that does not hold it.
  const commit = (await run('git', ['rev-parse', 'HEAD'])).text.trim(); if (!/^[0-9a-f]{40}$/.test(commit) || !(await run('git', ['cat-file', '-e', `${commit}:./package.json`])).ok) return null;
  const build = mkdtempSync(join(tmpdir(), 'platform-trial-')), bin = (name: string) => join(ROOT, 'node_modules/.bin', name), changed = await run('git', ['status', '--porcelain', '--', '.']);
  const [types, built, tests] = await Promise.all([run(bin('tsc'), ['--noEmit']), run(bin('vite'), ['build', 'apps/web', '--outDir', build, '--emptyOutDir', '--bypass-lock']), run(process.execPath, ['--import', 'tsx', '--test', '--test-reporter=tap', TESTED])]);
  rmSync(build, { recursive: true, force: true }); if (stop.aborted) return null;
  const count = (name: string) => Number(new RegExp(`^# ${name} (\\d+)$`, 'm').exec(tests.text)?.[1] ?? 0), counts = { passed: count('pass'), failed: count('fail'), skipped: count('skipped') };
  const note = `Run on this computer when the platform started.${changed.ok && !changed.text ? '' : ' This folder had changes that are not in the commit.'}`;
  return { commit, evidence: [
    { kind: 'typecheck', outcome: types.ok ? 'passed' : 'failed', counts: null, command: 'npx tsc --noEmit', note },
    { kind: 'build', outcome: built.ok ? 'passed' : 'failed', counts: null, command: 'npx vite build apps/web', note },
    { kind: 'tests', outcome: tests.ok && counts.passed > 0 && !counts.failed ? 'passed' : 'failed', counts, command: `node --import tsx --test ${TESTED}`, note: `${note} Only the access rules were tested, not the whole suite.` }] };
})();
