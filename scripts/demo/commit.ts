import { execFile } from 'node:child_process';

export const run = (command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env) => new Promise<{ ok: boolean; text: string }>(done => execFile(command, args, { cwd, env, maxBuffer: 1e8 }, (e, stdout) => done({ ok: !e, text: stdout })));
/** The commit this folder is in, or null. A copy without its history can lie inside another repository, and git would then answer with a commit that does not hold it. */
export async function commitOf(folder: string): Promise<string | null> {
  const { GIT_DIR: _, GIT_WORK_TREE: __, ...env } = process.env, commit = (await run('git', ['rev-parse', 'HEAD'], folder, env)).text.trim();
  return /^[0-9a-f]{40}$/.test(commit) && (await run('git', ['cat-file', '-e', `${commit}:./package.json`], folder, env)).ok ? commit : null;
}
