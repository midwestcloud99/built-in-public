// Which files `npm test` runs, and which look like tests but would be left out without a word.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SKIP = ['node_modules', 'dist', '.local', '.demo'];
export const isTest = (name: string) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(name);
/** `missed` holds files that use Node's test runner under a name that is not run, such as people_test.ts or people.Test.ts. */
export function findTests(root: string): { files: string[]; missed: string[] } {
  const all = readdirSync(root, { withFileTypes: true }).filter(e => !SKIP.includes(e.name))
    .flatMap(e => e.isDirectory() ? readdirSync(join(root, e.name), { recursive: true, encoding: 'utf8' }).map(f => join(e.name, f)) : [e.name]).filter(f => /\.[cm]?[jt]sx?$/i.test(f)).sort();
  return { files: all.filter(isTest), missed: all.filter(f => !isTest(f) && /(?:from|import|require)\s*\(?\s*['"](?:node:)?test['"]/.test(readFileSync(join(root, f), 'utf8'))) };
}
