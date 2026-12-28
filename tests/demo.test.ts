// The demo command: from an empty folder to the finished story, started again, and kept away from anything it did not make. scripts/demo/check.ts does the steps of docs/DEMO.md in a browser.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import test, { after } from 'node:test';
import type { ReviewReplyT } from '../modules/executive/contract.ts';
import { DECISION, numbersOf, QUESTION } from '../fixtures/story.ts';
import { DEMO_PORTS, openDemo } from '../scripts/demo/folder.ts';
import { readScript } from '../scripts/demo/script.ts';
import { attempts } from '../scripts/demo/story.ts';
import { commitOf } from '../scripts/demo/commit.ts';
import { markOf } from '../scripts/folder.ts';
import { ROOT, waitFor, whyNotStart } from '../scripts/local.ts';

const freePort = () => new Promise<number>(r => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => r(port)); }); });
const work = mkdtempSync(join(tmpdir(), 'platform-demo-test-')), port = await freePort(), db = await freePort(), dir = join(work, 'demo'), base = `http://127.0.0.1:${port}`;
type Running = { over: Promise<number | null>; text: () => string; stop: (signal?: NodeJS.Signals) => void; /** Nobody reads what it prints any more. */ leave: () => void; until: (text: string) => Promise<void> };
const all: Running[] = [];
after(async () => { for (const d of all) { d.stop(); await d.over; } rmSync(work, { recursive: true, force: true }); });
function demo(folder = dir, ...more: string[]): Running {
  const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/demo/main.ts', ...more], { cwd: ROOT, env: { ...process.env, PLATFORM_DEMO_DIR: folder, PLATFORM_PORT: String(port), PLATFORM_DB_PORT: String(db) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { out += d; });
  const over = new Promise<number | null>(r => child.once('exit', r)), d = { over, text: () => out, stop: (signal: NodeJS.Signals = 'SIGINT') => void child.kill(signal), leave: () => { child.stdout.destroy(); child.stderr.destroy(); }, until: (text: string) => waitFor(text, async () => { if (child.exitCode !== null) return true; return out.includes(text); }, 150_000).then(() => assert.ok(out.includes(text), out)) };
  all.push(d); return d;
}
/** Everything still running that has this test's folder or database in its command or environment. */
const left = () => execFileSync('ps', ['axeww', '-o', 'pid=,args='], { encoding: 'utf8', maxBuffer: 1e8 }).split('\n').filter(l => (l.includes(work) || l.includes(`127.0.0.1:${db}/`)) && !l.includes('ps axeww'));
const secret = () => JSON.parse(readFileSync(join(dir, 'env.json'), 'utf8')).demoPassword as string, state = () => JSON.parse(readFileSync(join(dir, 'demo.json'), 'utf8')).state;
async function reader(role: string) {
  const r = await fetch(`${base}/api/v1/session`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ email: `${role}@northline.example`, password: secret() }) }); assert.equal(r.status, 200);
  const cookie = r.headers.get('set-cookie')!.split(';')[0]!; return async <T = any>(path: string) => { const a = await fetch(`${base}/api/v1${path}`, { headers: { cookie } }); assert.equal(a.status, 200, path); return await a.json() as T; };
}

test('every numbered line of DEMO.md is a step a browser can check, and the script says what is not real', () => {
  const text = readFileSync(join(ROOT, 'docs/DEMO.md'), 'utf8'), steps = readScript(text), menu = steps.filter(s => s.do === 'menu').map(s => 'text' in s && s.text);
  for (const name of ['Data Platform', 'Knowledge Platform', 'AI Infrastructure', 'Agent Platform', 'Engineering & DevOps', 'Administration & Governance', 'Executive Management']) assert.ok(menu.includes(name), name);
  const parts = text.split(/^## (?=\d)/m).slice(1); assert.equal(parts.length, 7); for (const p of parts) for (const needed of ['**Say, to executives:**', '**Say, to technical people:**', '**Proves:**', '**Does not prove:**']) assert.ok(p.includes(needed), `${p.slice(0, 40)} ${needed}`);
  // Counted, so that the times cannot drift from the words: 145 words a minute, and some seconds for each action. A presenter says one of the two lines.
  const words = (t: string) => t.split(/\s+/).filter(Boolean).length, spoken = (p: string, who: string) => [...p.matchAll(new RegExp(`\\*\\*Say${who}:\\*\\* "([^"]+)"`, 'g'))].reduce((n, m) => n + words(m[1]!), 0) / (145 / 60);
  const SECONDS: Record<string, number> = { open: 2, 'sign in': 8, type: 5, look: 4 }, acting = (p: string) => readScript(p).reduce((n, s) => n + (SECONDS[s.do] ?? 3), 0), stated = (p: string) => Number(/\((?:[^()]*, )?(\d+) seconds\)/.exec(p)![1]);
  let total = spoken(text, ' first') + spoken(text.slice(text.indexOf('## Finish with')), ''); for (const p of parts.map(p => `## ${p.split(/^## /m)[0]}`)) { const need = acting(p) + Math.max(spoken(p, ', to executives'), spoken(p, ', to technical people')); assert.ok(stated(p) >= Math.floor(need) && stated(p) <= need + 6, `${p.slice(0, 40)} needs ${need.toFixed(0)} seconds`); total += stated(p); }
  assert.ok(total <= 285, `${total.toFixed(0)} seconds leaves no margin in five minutes`);
  const short = text.slice(text.indexOf('## The one-minute'), text.indexOf('## The five-minute')), minute = acting(short) + spoken(short, ''); assert.ok(minute <= stated(short) && stated(short) <= 55, `the short version needs ${minute.toFixed(0)} seconds`); assert.ok(readScript(short).filter(s => s.do === 'menu').length <= 3);
  // Sentences that were said before and were not true.
  const said = text.replace(/\s+/g, ' '); for (const wrong of [/find out before paying/i, /never counted/i, /only work after that/i, /who it would break/i, /\b25 of 40\b|for 25\b/, /each person and each document/i, /pay for (it|an agent)/i, /only scaling/i]) assert.doesNotMatch(said, wrong);
  for (const p of [short, text.slice(text.indexOf('## Finish'))]) assert.match(p, /This does not show that the agent works\. It shows that the platform refuses to scale it until someone has measured it\./); assert.match(short, /Nobody can supply the missing results today, because no real model can be connected\./); assert.match(said, /platform\.log`\. Do not send/);
  assert.match(text, /people, cases and procedures are invented\. The model is simulated.*It all runs on this computer\./); assert.match(said, /runs on this computer only\. A read-only copy of the portal can be published as static files with `npm run deploy`/); assert.doesNotMatch(text, /\b[0-9a-f]{12}\b/);
  assert.throws(() => readScript('## 1. Part\n\n1. Wave at the audience.'), /nobody can check this line/); assert.throws(() => readScript('1. Look for something nice.'), /nobody can check/);
});

test('the demo knows no test question, label or expected answer, and the platform does not know them', () => {
  const graph = (from: string[]) => { const seen = new Map<string, string>(), queue = from.map(f => join(ROOT, f)); for (let f = queue.pop(); f; f = queue.pop()) { if (seen.has(f) || !/\.tsx?$/.test(f)) continue; const code = readFileSync(f, 'utf8'); seen.set(f, code); for (const m of code.matchAll(/(?:from|import)\s*\(?\s*'(\.[^']+)'/g)) queue.push(resolve(dirname(f), m[1]!)); } return new Map([...seen].map(([f, code]) => [relative(ROOT, f), code])); };
  const demo = graph(['scripts/demo/main.ts', 'scripts/demo/check.ts']), platform = graph(['scripts/start.ts', 'scripts/stack.ts', 'apps/api/main.ts', 'apps/worker/main.ts', 'apps/web/src/main.tsx']); assert.ok(demo.has('fixtures/story.ts') && platform.has('scripts/local.ts'));
  for (const f of platform.keys()) assert.doesNotMatch(f, /^scripts\/demo|^fixtures\/story/); for (const [f, code] of demo) { assert.doesNotMatch(f, /evaluation\/|\.test\./); assert.doesNotMatch(code.replace(/^\s*(\/\/|\*|\/\*).*$/gm, ''), /questions\.csv|case-labels|expected\.json|change-requests/, f); }
  // What people type in the demo is not a test question either, however it is spaced or written.
  const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(), questions = plain(readFileSync(join(ROOT, 'docs/scenario/fixtures/questions.csv'), 'utf8')), typed = readScript().flatMap(s => s.do === 'type' ? [s.text] : []); assert.ok(typed.length > 0); for (const q of [QUESTION, ...typed]) { assert.equal(q, QUESTION); assert.ok(!questions.includes(plain(q)), q); }
  const asked = readFileSync(join(ROOT, 'docs/scenario/fixtures/questions.csv'), 'utf8').trim().split(/\r?\n/).slice(1).map(l => plain(/^Q\d+,[^,]*,[^,]*,(.*),[a-z_]+,[^,]*,[a-z_]+$/.exec(l)![1]!)), copied = (code: string) => asked.filter(q => plain(code).includes(q));
  assert.equal(asked.length, 60); assert.deepEqual(copied(`fill('[name=q]', 'Open  nl-kb-08, and summarise it!')`), ['open nl kb 08 and summarise it'], 'control'); assert.ok(demo.has('scripts/demo/story.ts')); for (const [f, code] of demo) if (/^(scripts|fixtures)\//.test(f)) assert.deepEqual(copied(code), [], f);
});

test('the attempts of a request keep their order when the clock steps back', () => {
  const call = (attempt: number, createdAt: string, runId = 'a') => ({ runId, attempt, createdAt, status: ['outcome_unknown', 'outcome_unknown', 'answered'][attempt - 1]!, reason: null, fallbackFor: null });
  // As the API gives them, the newest time first. The clock went back before the second attempt and again before the third.
  const listed = [call(1, '2026-01-01T00:00:03Z'), call(1, '2026-01-01T00:00:02.5Z', 'b'), call(2, '2026-01-01T00:00:02Z'), call(3, '2026-01-01T00:00:01Z')];
  assert.deepEqual(attempts(listed, 'a').map(c => c.attempt), [1, 2, 3]); assert.deepEqual(attempts([...listed].reverse(), 'a').map(c => c.attempt), [1, 2, 3]); assert.equal(attempts(listed, 'b').length, 1);
});

test('a copy without a history of its own names no commit, not even that of a repository around it', async () => {
  const outer = join(work, 'outer'), copy = join(outer, 'copy/platform'), git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...a], { cwd: outer, encoding: 'utf8' });
  mkdirSync(copy, { recursive: true }); writeFileSync(join(outer, 'package.json'), '{}'); git('init', '-q'); git('add', 'package.json'); git('commit', '-q', '-m', 'Other work'); writeFileSync(join(copy, 'package.json'), '{}');
  assert.equal(await commitOf(copy), null); git('add', '.'); git('commit', '-q', '-m', 'The copy'); assert.equal(await commitOf(copy), git('rev-parse', 'HEAD').trim(), 'control');
});

test('a folder the demo did not make is refused and left as it was', async () => {
  const open = (d: string, again = false) => openDemo({ dir: d, again, why: async () => null }), theirs = join(work, 'theirs'), content = () => readdirSync(theirs).map(f => [f, readFileSync(join(theirs, f), 'utf8')]);
  mkdirSync(theirs); writeFileSync(join(theirs, 'env.json'), 'mine'); const before = content();
  for (const again of [false, true]) await assert.rejects(open(theirs, again), /did not make/); assert.deepEqual(content(), before);
  writeFileSync(join(theirs, 'demo.json'), '{"made":"someone else","state":"ready"}'); await assert.rejects(open(theirs, true), /did not make/); assert.equal(readFileSync(join(theirs, 'env.json'), 'utf8'), 'mine');
  // The normal platform's folder is refused even if it is empty, looks like a demo, or is reached another way.
  const normal = join(work, 'normal'), link = join(work, 'link'); mkdirSync(normal); symlinkSync(normal, link); writeFileSync(join(normal, 'demo.json'), '{"made":"enterprise-ai-platform demo","state":"ready"}');
  const stack = readFileSync(join(ROOT, 'scripts/stack.ts'), 'utf8'); for (const [name, own] of [['PLATFORM_PORT', DEMO_PORTS.api], ['PLATFORM_DB_PORT', DEMO_PORTS.db]] as const) assert.notEqual(Number(new RegExp(`${name} \\?\\? (\\d+)`).exec(stack)![1]), own, 'both can run at once');
  const kept = process.env.PLATFORM_DIR; process.env.PLATFORM_DIR = normal; try { for (const d of [normal, link, join(normal, 'inside'), join(link, 'inside'), work]) await assert.rejects(open(d, true), /normal local platform/, d); } finally { if (kept === undefined) delete process.env.PLATFORM_DIR; else process.env.PLATFORM_DIR = kept; }
  assert.deepEqual(readdirSync(normal), ['demo.json']); for (const d of [join(ROOT, '.local'), join(ROOT, '.local/x'), ROOT]) await assert.rejects(open(d, true), /normal local platform/);
});

test('an unfinished demo starts over, a finished one stays unless asked, and only its own files are deleted', async () => {
  const d = join(work, 'states'), open = (again = false, problem: string | null = null) => openDemo({ dir: d, again, why: async () => problem }), put = () => { mkdirSync(join(d, 'pgdata/global'), { recursive: true }); mkdirSync(join(d, 'pgdata/base/5'), { recursive: true }); for (const f of ['PG_VERSION', 'global/pg_control']) writeFileSync(join(d, 'pgdata', f), 'x'); writeFileSync(join(d, 'pgdata/postgresql.conf'), `cluster_name = '${markOf(d)}'\n`); writeFileSync(join(d, 'env.json'), '{"owner":"a","api":"b","worker":"c","demoPassword":"d"}'); };
  const first = await open(); assert.equal(first.ready, false); put(); writeFileSync(join(d, 'notes.txt'), 'keep'); assert.equal((await open()).ready, false); assert.deepEqual(readdirSync(d).sort(), ['demo.json', 'notes.txt']);
  put(); first.finished(); const second = await open(); assert.deepEqual([second.ready, second.older], [true, false]); assert.ok(existsSync(join(d, 'env.json')));
  await assert.rejects(open(true, 'Already running'), /Already running/); assert.ok(existsSync(join(d, 'env.json')), 'refused before anything was deleted');
  assert.equal((await open(true)).ready, false); assert.deepEqual(readdirSync(d).sort(), ['demo.json', 'notes.txt']);
  // Cut short while the database was being made. The shared advice is a command that would delete the normal platform's data, so the demo never shows it and starts over.
  put(); writeFileSync(join(d, 'database-unfinished'), ''); const [a, b] = [await freePort(), await freePort()], real = () => openDemo({ dir: d, again: false, why: f => whyNotStart(f, a, b) }); assert.match((await whyNotStart(d, a, b))!, /db:reset/, 'control');
  assert.equal((await real()).ready, false); assert.deepEqual(readdirSync(d).sort(), ['demo.json', 'notes.txt']);
  put(); writeFileSync(join(d, 'demo.json'), '{"made":"enterprise-ai-platform demo","state":"ready","contract":"0.0.1"}'); assert.equal((await open()).older, true);
});

test('from an empty folder to the finished story, which is kept until someone asks to start again', { timeout: 600_000 }, async () => {
  // Stopped halfway: nothing is offered, and the next start begins again.
  const cut = demo(); await cut.until('4 of 9'); cut.stop(); assert.equal(await Promise.race([cut.over, new Promise(r => setTimeout(r, 40_000, 'still running after 40 seconds'))]), 0, cut.text()); assert.deepEqual(left(), [], 'nothing goes on unseen'); assert.doesNotMatch(cut.text(), /The demo is running|could not be prepared/); assert.equal(state(), 'preparing');
  // The files that npm start serves are not touched. The demo serves its own.
  const normal = join(ROOT, 'dist/web'), pages = () => existsSync(normal) ? readdirSync(normal, { recursive: true }).map(f => `${f} ${statSync(join(normal, String(f))).ino} ${statSync(join(normal, String(f))).mtimeMs}`).sort() : [], before = pages(), scripts = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts; assert.equal(scripts.predemo, undefined);
  const one = demo(); await one.until('Press Ctrl+C'); assert.deepEqual(pages(), before); writeFileSync(join(dir, 'build/web/own.txt'), 'the demo'); assert.equal(await (await fetch(`${base}/own.txt`)).text(), 'the demo'); assert.equal(state(), 'ready'); assert.match(one.text(), /Everything is fictional, the model is simulated, and it all runs on this computer/); assert.doesNotMatch(one.text(), /"service":/);
  const auditor = await reader('auditor'), ids = async () => (await auditor('/runs')).items.map((r: { id: string }) => r.id) as string[], runs = await ids(), [idea] = (await auditor('/initiatives')).items; assert.equal(runs.length, 6);
  const refusals = (await auditor('/decisions')).items.filter((d: { outcome: string }) => d.outcome !== 'allow').map((d: { actor: string; action: string; reasonCode: string }) => `${d.actor}: ${d.action} ${d.reasonCode}`).sort();
  assert.deepEqual(refusals, ['Avery Cole: platform.resume separation_of_duties', 'Casey Lin: case.record_queue approval_required', 'Casey Lin: model.test classification_exceeds_grant', 'Casey Lin: run.start platform_stopped', 'Casey Lin: tool.call classification_exceeds_grant', 'Jordan Blake: agent.activate risk_approval_required', 'Jordan Blake: agent.activate separation_of_duties', 'Morgan Reyes: initiative.approve separation_of_duties', 'Morgan Reyes: investment.decide evidence_missing']);
  const files = (await auditor('/modules/data/imports')).items.map((f: { status: string; accepted: number }) => [f.status, f.accepted]); assert.deepEqual(files.sort(), [['held', 0], ['loaded', 100]]);
  const agents = (await auditor('/modules/governance/agents')).items.map((a: { name: string; versions: { status: string; approver: string }[] }) => [a.name, a.versions[0]!.status, a.versions[0]!.approver]).sort(); assert.deepEqual(agents, [['case-triage', 'active', 'Jordan Blake'], ['security-triage', 'active', 'Taylor Quinn']]);
  const [release] = (await auditor('/modules/engineering/releases')).items; assert.deepEqual([release.status, release.decidedBy], ['approved', 'Jordan Blake']);
  const evidence = (await auditor(`/modules/engineering/releases/${release.id}`)).evidence.find((e: { kind: string }) => e.kind === 'tests'); assert.ok(evidence.passed > 5 && evidence.failed === 0); assert.match(evidence.note, /not the whole suite/);
  const investment = (await auditor('/modules/executive/overview')).initiatives.find((i: { id: string }) => i.id === idea.id).approved.id, { review } = await auditor<ReviewReplyT>(`/modules/executive/cases/${investment}/review`); assert.deepEqual([(await auditor(`/modules/executive/initiatives/${idea.id}/decisions`)).items.length, review.answers.scale.support, review.tests.conventional_automation?.passed, review.tests.ai_assisted], [0, 'evidence_missing', false, null]); assert.deepEqual(numbersOf(review), DECISION, 'the pictures show the same numbers');
  // A second one is refused while the first goes on.
  const twice = demo(dir, '--again'); assert.equal(await twice.over, 1); assert.match(twice.text(), /already running/); assert.doesNotMatch(twice.text(), /TERMINATION NOTICE/); assert.deepEqual(await ids(), runs);
  one.stop(); assert.equal(await one.over, 0); assert.deepEqual(left(), []);
  // Another program, such as the owner's own platform, has the port. It is named and nothing is touched, even if asked to start again.
  const other = createServer(); await new Promise<void>(r => other.listen(port, '127.0.0.1', r)); try { const no = demo(dir, '--again'); assert.equal(await no.over, 1); assert.match(no.text(), new RegExp(`Port ${port}, for the portal, is in use by another program[^]*npm run demo`)); assert.equal(state(), 'ready'); assert.ok(existsSync(join(dir, 'pgdata'))); } finally { await new Promise(r => other.close(r)); }
  const two = demo(); await two.until('Press Ctrl+C'); assert.match(two.text(), /as it was left/); assert.doesNotMatch(two.text(), /of 9/); assert.deepEqual((await (await reader('auditor'))('/runs')).items.map((r: { id: string }) => r.id), runs); two.stop(); assert.equal(await two.over, 0);
  const three = demo(dir, '--again'); await three.until('Press Ctrl+C'); const fresh = (await (await reader('auditor'))('/runs')).items.map((r: { id: string }) => r.id) as string[]; assert.equal(fresh.length, 6); assert.ok(!fresh.some(id => runs.includes(id))); three.stop(); assert.equal(await three.over, 0);
  // npm is killed and passes nothing on. The demo sees it and ends, and leaves nothing running.
  const npm = spawn('npm', ['run', 'demo'], { cwd: ROOT, env: { ...process.env, PLATFORM_DEMO_DIR: dir, PLATFORM_PORT: String(port), PLATFORM_DB_PORT: String(db) }, stdio: ['ignore', 'pipe', 'inherit'] }); let said = ''; npm.stdout.on('data', d => { said += d; });
  try { await waitFor('the demo under npm', async () => said.includes('Press Ctrl+C'), 100_000); assert.ok(left().length > 0, 'control'); } finally { npm.kill('SIGKILL'); }
  try { await waitFor('the demo to end after npm', async () => left().length === 0, 30_000); } finally { for (const l of left()) if (l.includes('scripts/demo/main.ts')) process.kill(Number(l.trim().split(' ')[0]), 'SIGTERM'); }
});

test('a build at the same moment and a link in place of the pages do no harm, and nothing stays when nobody reads or the demo is killed', { timeout: 600_000 }, async () => {
  const d = join(work, 'alone'), theirs = join(work, 'theirs'), elsewhere = join(work, 'elsewhere'), gone = (what: string) => waitFor(what, async () => left().length === 0, 45_000).catch(e => assert.fail(`${(e as Error).message}\n${left().join('\n')}`));
  const vite = (...a: string[]) => [join(ROOT, 'node_modules/.bin/vite'), 'build', 'apps/web', '--outDir', theirs, ...a], pages = () => readdirSync(theirs, { recursive: true }).map(f => `${f} ${statSync(join(theirs, String(f))).mtimeMs}`).sort();
  // A build that goes on for as long as the demo is prepared, and holds Vite's lock.
  const build = spawn(process.execPath, vite('--watch'), { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }); let built = ''; build.stdout.on('data', x => { built += x; });
  try {
    // Vite also notes when the holder started, worked out from the clock. When that steps back, the holder looks like another process and its lock is deleted. Without the note, only the process counts.
    const locks = join(ROOT, 'node_modules/.vite/lock'), note = await waitFor('the lock', async () => existsSync(locks) && readdirSync(locks).filter(f => f.endsWith('.json')).map(f => join(locks, f)).find(f => { try { return JSON.parse(readFileSync(f, 'utf8')).pid === build.pid; } catch { return false; } }), 60_000);
    const { startTime: _, ...holder } = JSON.parse(readFileSync(note, 'utf8')); writeFileSync(note, JSON.stringify(holder));
    const held = (when: string) => assert.throws(() => execFileSync(process.execPath, vite('--emptyOutDir=false'), { cwd: ROOT, stdio: 'pipe' }), /another Vite build process/, `control: the lock is held ${when}`);
    await waitFor('the other build', async () => /built in/.test(built), 60_000); const before = pages(); assert.ok(before.length > 1);
    held('before'); const one = demo(d); await one.until('Press Ctrl+C'); held('until the demo was ready'); assert.doesNotMatch(one.text(), /Failed here/); assert.deepEqual(pages(), before);
    const page = await (await fetch(base)).text(), script = /src="(\/assets\/[^"]+\.js)"/.exec(page)![1]!; assert.equal((await fetch(base + script)).status, 200);
    one.leave(); assert.equal(await Promise.race([one.over, new Promise(r => setTimeout(r, 45_000, 'still running after 45 seconds'))]), 0);
  } finally { build.kill('SIGTERM'); }
  await gone('everything to end after the last reader left');
  // Whoever put a link there, what is behind it stays.
  mkdirSync(join(elsewhere, 'web'), { recursive: true }); for (const f of ['keep.txt', 'web/keep.txt']) writeFileSync(join(elsewhere, f), 'keep');
  for (const [link, to] of [['build/web', join(elsewhere, 'web')], ['build', elsewhere]] as const) {
    rmSync(join(d, link), { recursive: true }); symlinkSync(to, join(d, link)); const two = demo(d); await two.until('Press Ctrl+C');
    assert.deepEqual(readdirSync(elsewhere, { recursive: true }).sort(), ['keep.txt', 'web', 'web/keep.txt'], link); assert.equal((await fetch(base)).status, 200);
    two.stop('SIGKILL'); await two.over; await gone('everything to end after the demo was killed');
  }
  // A real pipe, and the reader leaves while the story is told.
  const piped = spawn('sh', ['-c', `"${process.execPath}" --import tsx scripts/demo/main.ts --again | head -n 5`], { cwd: ROOT, env: { ...process.env, PLATFORM_DEMO_DIR: d, PLATFORM_PORT: String(port), PLATFORM_DB_PORT: String(db) }, stdio: ['ignore', 'pipe', 'ignore'] }); let seen = ''; piped.stdout.on('data', x => { seen += x; });
  await new Promise(r => piped.once('exit', r)); await gone('everything to end after head'); assert.match(seen, /3 of 9/); assert.equal(JSON.parse(readFileSync(join(d, 'demo.json'), 'utf8')).state, 'preparing');
});
