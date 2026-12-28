// What may be deleted from a data folder, and when. Everything here happens in temporary folders of this test. tests/start.test.ts does the same with a real platform running.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { deleteData, markOf, noteStart, numberOf, unfinishedFile, whatIsUnfinished, whyLocked } from '../scripts/folder.ts';
import { ROOT } from '../scripts/local.ts';

const work = mkdtempSync(join(tmpdir(), 'platform-folder-')); after(() => rmSync(work, { recursive: true, force: true }));
const SECRETS = JSON.stringify({ owner: 'a', api: 'b', worker: 'c', demoPassword: 'd' }), DEMO = JSON.stringify({ made: 'enterprise-ai-platform demo', state: 'ready', contract: '1.0.0' });
let n = 0;
/** A folder as a platform leaves it, as far as these checks look. */
function folder({ whole = true, mark = true, secrets = SECRETS } = {}) {
  const dir = join(work, `f${++n}`), data = join(dir, 'pgdata'); for (const d of ['global', ...(whole ? ['base/5'] : [])]) mkdirSync(join(data, d), { recursive: true });
  for (const f of ['PG_VERSION', 'global/pg_control']) writeFileSync(join(data, f), 'x'); writeFileSync(join(data, 'postgresql.conf'), mark ? `cluster_name = '${markOf(dir)}'\t\t# added\n` : '#cluster_name = \'\'\n'); writeFileSync(join(dir, 'env.json'), secrets); return dir;
}
const all = (dir: string) => (readdirSync(dir, { recursive: true }) as string[]).sort().map(f => { try { return `${f}: ${readFileSync(join(dir, f), 'utf8')}`; } catch { return f; } });
const run = (script: string, env: Record<string, string>, ...more: string[]) => { const { PLATFORM_DIR: _, ...rest } = process.env, r = spawnSync(process.execPath, ['--import', 'tsx', script, ...more], { cwd: ROOT, env: { ...rest, ...env }, encoding: 'utf8', timeout: 30_000 }); return { code: r.status, text: r.stdout + r.stderr }; };
const reset = (dir: string, env = {}) => run('scripts/reset.ts', { ...env, PLATFORM_DIR: dir });
/** Three ways in which processes cannot be listed: no ps, one that does not know the options, and one that shows nothing. */
const paths = ['exit 1', 'exit 0', ''].map((body, i) => { const p = join(work, `bin${i}`); mkdirSync(p); if (body) { writeFileSync(join(p, 'ps'), `#!/bin/sh\n${body}\n`); chmodSync(join(p, 'ps'), 0o755); } return p; });

test('if processes cannot be listed, neither the reset nor the demo deletes anything', () => {
  for (const PATH of paths) {
    const dir = folder(), before = all(dir), r = reset(dir, { PATH }); assert.equal(r.code, 1, r.text); assert.match(r.text, /Nothing was deleted from .*The command ps does not work here/); assert.deepEqual(all(dir), before);
    for (const [again, whole] of [[true, true], [false, false]] as const) {
      const demo = folder({ whole }); writeFileSync(join(demo, 'demo.json'), DEMO); const was = all(demo), d = run('scripts/demo/main.ts', { PATH, PLATFORM_DEMO_DIR: demo, PLATFORM_PORT: '4910', PLATFORM_DB_PORT: '54929' }, ...(again ? ['--again'] : []));
      assert.equal(d.code, 1, d.text); assert.match(d.text, /Nothing was deleted from/); assert.deepEqual(all(demo), was, 'also what it says about itself');
    }
  }
  const dir = folder(), r = reset(dir); assert.equal(r.code, 0, r.text); assert.ok(!existsSync(dir), 'control: with ps it is deleted');
});
test('a database that may still use the folder is not deleted, whoever started it', async () => {
  const dir = folder(), pid = join(dir, 'pgdata/postmaster.pid'); noteStart(dir); const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', 'postgres'], { stdio: 'ignore' }), plain = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  try {
    for (const said of [`${other.pid}\n`, `-${other.pid}\n`, 'no number\n', '']) { writeFileSync(pid, said); assert.throws(() => deleteData(dir, ['pgdata']), /may be a database that is using it/, said); assert.ok(existsSync(pid)); }
    writeFileSync(pid, `-${plain.pid}\n`); assert.equal(deleteData(dir, ['pgdata']), true, 'the number now belongs to something else');
  } finally { for (const p of [other, plain]) { p.kill(); await new Promise(r => p.once('exit', r)); } }
});
/** A program that is no database, and the number of one of its threads. */
async function program(...more: [cwd?: string, name?: string]) {
  const p = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', more[1] ?? 'other'], { stdio: 'ignore', cwd: more[0] }); await new Promise(r => p.once('spawn', r)); let thread = 0;
  for (let i = 0; i < 100 && !thread; i++) { thread = Number(readdirSync(`/proc/${p.pid}/task`).find(t => t !== String(p.pid)) ?? 0); if (!thread) await new Promise(r => setTimeout(r, 20)); } assert.ok(thread);
  return { pid: p.pid!, thread, end: async () => { p.kill(); await new Promise(r => p.once('exit', r)); } };
}
test('a number in postmaster.pid that now belongs to another program: the advice to delete that file is given only if no database can be using the data', async () => {
  const dir = folder(), pid = join(dir, 'pgdata/postmaster.pid'), other = await program(), named = await program(undefined, 'postgres'), rm = /run: rm '.*pgdata\/postmaster\.pid'/;
  const note = join(dir, 'started-on'), noted = (change: object) => { noteStart(dir); writeFileSync(note, JSON.stringify({ ...JSON.parse(readFileSync(note, 'utf8')), ...change })); };
  try {
    noteStart(dir);
    for (const number of [other.pid, other.thread]) { writeFileSync(pid, `${number}\n`); assert.match(whyLocked(dir)!, rm); assert.match(whyLocked(dir)!, /The data is kept/); assert.doesNotMatch(whyLocked(dir)!, /db:reset/); }
    // Each of these may be a database that uses it.
    const careful = () => { const said = whyLocked(dir)!; assert.match(said, /may be a database that is using this data[^]*The data is kept/); assert.doesNotMatch(said, /rm |delete|db:reset/); };
    writeFileSync(pid, `${named.pid}\n`); careful(); writeFileSync(pid, `${other.thread}\n`);
    const part = await program(join(dir, 'pgdata'), 'postgres'); try { careful(); assert.throws(() => deleteData(dir, ['pgdata']), new RegExp(`Process ${part.pid} may be a database`)); } finally { await part.end(); }
    const path = process.env.PATH; process.env.PATH = paths[0]; try { careful(); } finally { process.env.PATH = path; }
    // Only a proven start here is enough: in this process space, or before a restart of this computer.
    assert.match(whyLocked(dir)!, rm, 'control'); noted({ boot: 'other', space: 'pid:[1]' }); assert.match(whyLocked(dir)!, rm, 'after a restart');
    const first = (where: RegExp) => { const said = whyLocked(dir)!; assert.match(said, where); assert.match(said, /First make sure that no other computer or container uses this folder[^]*The data is kept/); assert.doesNotMatch(said, /\brm |run:|db:reset|end that program/); };
    for (const change of [{ space: 'pid:[1]' }, { boot: 'other', computer: 'other' }]) { noted(change); first(/last started in another container or on another computer/); }
    const unknown = /not known where the platform was last started/; for (const text of ['', 'null', '{}', '{"computer":', '7']) { writeFileSync(note, text); first(unknown); }
    for (const change of [{ space: '' }, { boot: '' }, { boot: 'other', computer: '' }]) { noted(change); first(unknown); }
    rmSync(note); mkdirSync(note); first(unknown); rmSync(note, { recursive: true }); first(unknown); noteStart(dir);
    assert.ok(existsSync(pid), 'looking deletes nothing'); assert.equal(deleteData(dir, ['pgdata']), true, 'the number of a thread is not that of a database');
  } finally { await other.end(); await named.end(); }
  const free = folder(); assert.equal(whyLocked(free), null); writeFileSync(join(free, 'pgdata/postmaster.pid'), `${other.pid}\n`); assert.equal(whyLocked(free), null, 'PostgreSQL deals with the number of a process that has ended');
});
test('what was started in another container or on another computer is not deleted, but after a restart of this one it can be', () => {
  for (const [change, gone] of [[{ space: 'pid:[1]' }, false], [{ boot: 'other', computer: 'other' }, false], [{ boot: 'other', space: 'pid:[1]' }, true], [{}, true]] as const) {
    const dir = folder(); noteStart(dir); const file = join(dir, 'started-on'); writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), ...change })); writeFileSync(join(dir, 'pgdata/postmaster.pid'), '999999999\n');
    const before = all(dir), r = reset(dir); if (gone) { assert.equal(r.code, 0, r.text); assert.ok(!existsSync(dir)); continue; }
    assert.equal(r.code, 1, r.text); assert.match(r.text, /Nothing was deleted from .*another container or on another computer/); assert.deepEqual(all(dir), before);
    rmSync(join(dir, 'pgdata/postmaster.pid')); assert.equal(reset(dir).code, 0, 'stopped in order there');
  }
});
test('if it is not known where the platform was last started, neither the reset nor the demo deletes data that was not stopped in order', () => {
  for (const text of [null, '', '{"computer":']) {
    const make = () => { const dir = folder(); writeFileSync(join(dir, 'pgdata/postmaster.pid'), '999999999\n'); if (text !== null) writeFileSync(join(dir, 'started-on'), text); return dir; };
    const dir = make(), before = all(dir), r = reset(dir); assert.equal(r.code, 1, r.text); assert.match(r.text, /Nothing was deleted from [^]*not known where[^]*Make sure that no other computer or container uses this folder/); assert.deepEqual(all(dir), before);
    const demo = make(); writeFileSync(join(demo, 'demo.json'), DEMO); const was = all(demo), d = run('scripts/demo/main.ts', { PLATFORM_DEMO_DIR: demo, PLATFORM_PORT: '4910', PLATFORM_DB_PORT: '54929' }, '--again'); assert.equal(d.code, 1, d.text); assert.match(d.text, /not known where/); assert.deepEqual(all(demo), was);
    rmSync(join(dir, 'pgdata/postmaster.pid')); assert.equal(reset(dir).code, 0, 'one that was stopped in order can be deleted');
  }
});
test('files that only have the name of a small file of the platform are not deleted', () => {
  for (const name of ['platform.pid', 'database-unfinished', 'started-on']) for (const text of ['', '1234', 'my notes']) {
    const alone = join(work, `alone${++n}`), beside = folder(); mkdirSync(alone); mkdirSync(join(alone, 'pgdata')); writeFileSync(join(alone, name), text); writeFileSync(join(beside, name), text);
    let before = all(alone), r = reset(alone); assert.equal(r.code, 1, r.text); assert.match(r.text, new RegExp(`${name} was not made by this platform`)); assert.deepEqual(all(alone), before);
    before = all(beside); r = reset(beside); if (text === 'my notes') { assert.equal(r.code, 1, r.text); assert.deepEqual(all(beside), before); } else if (!text) assert.equal(r.code, 0, r.text);
  }
});
test('the reset deletes only what the platform made, and says where', () => {
  const dir = folder(); writeFileSync(join(dir, 'notes.txt'), 'keep'); writeFileSync(join(dir, 'platform.pid'), '1'); let r = reset(dir);
  assert.equal(r.code, 0, r.text); assert.match(r.text, new RegExp(`Local data removed from ${dir}\\.`)); assert.deepEqual(all(dir), ['notes.txt: keep']); assert.match(reset(dir).text, /There was no local data in/);
  for (const strange of [folder({ secrets: 'SECRET=1' }), folder({ secrets: '{"owner":"me"}' }), folder({ mark: false })]) { const before = all(strange); r = reset(strange); assert.equal(r.code, 1, r.text); assert.match(r.text, /was not made by this platform/); assert.deepEqual(all(strange), before); }
  // One that was cut short before it had its mark is known by its number.
  const begun = folder({ whole: false, mark: false }); writeFileSync(unfinishedFile(begun), numberOf(join(begun, 'pgdata'))); assert.equal(reset(begun).code, 0); assert.ok(!existsSync(begun));
});
test('at the usual place data from before there were marks can still be deleted, but not through a link', () => {
  // A copy of the two scripts, whose usual place is in this test's own folder.
  const copy = join(work, 'copy'), place = join(copy, '.local'); mkdirSync(join(copy, 'scripts'), { recursive: true }); for (const f of ['folder.ts', 'reset.ts']) cpSync(join(ROOT, 'scripts', f), join(copy, 'scripts', f)); writeFileSync(join(copy, 'package.json'), '{"type":"module"}');
  const old = () => folder({ mark: false }); renameSync(old(), place); const r = run(join(copy, 'scripts/reset.ts'), {}); assert.equal(r.code, 0, r.text); assert.match(r.text, new RegExp(`removed from ${place}\\.`)); assert.ok(!existsSync(place));
  const elsewhere = old(), before = all(elsewhere); symlinkSync(elsewhere, place); const no = run(join(copy, 'scripts/reset.ts'), {}); assert.equal(no.code, 1, no.text); assert.deepEqual(all(elsewhere), before);
});
test('an empty name, a file and links are answered in plain words', () => {
  const file = join(work, 'file'), link = join(work, 'link'), nowhere = join(work, 'nowhere'), dir = folder(); writeFileSync(file, 'keep'); symlinkSync(dir, link); symlinkSync(join(work, 'none'), nowhere);
  for (const [given, reason] of [['', /PLATFORM_DIR is empty/], [file, /is not a folder/], [join(file, 'inside'), /is not a folder/], [nowhere, /is a link to something that does not exist/]] as const) for (const script of ['scripts/reset.ts', 'scripts/start.ts', 'scripts/stack.ts']) {
    const r = run(script, { PLATFORM_DIR: given }); assert.equal(r.code, 1, r.text); assert.match(r.text, reason); assert.doesNotMatch(r.text, /\n +at |node:/);
  }
  const r = reset(link); assert.equal(r.code, 0, r.text); assert.match(r.text, new RegExp(`removed from ${dir}\\.`), 'the real place'); assert.deepEqual(readdirSync(dir), []); assert.equal(readFileSync(file, 'utf8'), 'keep'); assert.match(reset(join(work, 'never')).text, /does not exist/);
});
test('only the database whose setting up was cut short is said to hold no data', () => {
  const dir = folder({ whole: false }), data = join(dir, 'pgdata'), begin = () => writeFileSync(unfinishedFile(dir), numberOf(data)); begin();
  assert.match(whatIsUnfinished(dir)!, /is incomplete\. Its first start was cut short, so it holds no data yet\.[^]*db:reset/);
  // Another folder in its place: a damaged one, and then a whole one.
  renameSync(data, join(dir, 'first')); cpSync(join(dir, 'first'), data, { recursive: true }); assert.match(whatIsUnfinished(dir)!, /is incomplete\.\n/); mkdirSync(join(data, 'base/5'), { recursive: true }); assert.equal(whatIsUnfinished(dir), null);
  // The same folder with other contents: a database of its own shows that it was finished.
  begin(); assert.match(whatIsUnfinished(dir)!, /holds no data yet/, 'control'); mkdirSync(join(data, 'base/16386')); assert.equal(whatIsUnfinished(dir), null);
});
