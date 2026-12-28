// Starts the demo in a temporary folder and does every numbered line of docs/DEMO.md in a browser, on a wide and a narrow screen.
//
//   PLAYWRIGHT_DIR=/a/folder/with/playwright node --import tsx scripts/demo/check.ts
//
// Playwright is not a dependency of this project, and the demo does not need it. PLATFORM_PORT and PLATFORM_DB_PORT choose the ports. SHOTS names a folder for a picture of each part.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, waitFor } from '../local.ts';
import { DEMO_PORTS } from './folder.ts';
import { readScript, type Step } from './script.ts';

const from = process.env.PLAYWRIGHT_DIR; if (!from) { console.error('Set PLAYWRIGHT_DIR to a folder with Playwright. Nothing was checked.'); process.exit(1); }
const need = createRequire(join(from, 'package.json')), { chromium } = existsSync(join(from, 'index.js')) ? need(from) : need('playwright');
const steps = readScript(), work = mkdtempSync(join(tmpdir(), 'platform-demo-')), dir = join(work, 'data'), base = `http://127.0.0.1:${process.env.PLATFORM_PORT ?? DEMO_PORTS.api}`, shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
let out = ''; const demo = spawn(process.execPath, ['--import', 'tsx', 'scripts/demo/main.ts'], { cwd: ROOT, env: { ...process.env, PLATFORM_DEMO_DIR: dir, PLATFORM_SIGNIN: '1' /* The script signs in as each person, as docs/DEMO.md says. */ }, stdio: ['ignore', 'pipe', 'pipe'] });
demo.stdout.on('data', d => { out += d; }); demo.stderr.on('data', d => { out += d; }); const over = new Promise(r => demo.once('exit', r));

type Page = any; // Playwright's types are not here either.
async function take(p: Page, s: Step, password: string) {
  const main = p.locator('main'), seen = (l: Page) => l.filter({ visible: true }).first();
  if (s.do === 'open') return p.goto(base);
  if (s.do === 'sign in') { await p.fill('[name=email]', s.email); await p.fill('[name=password]', password); await p.click('button.primary'); return p.locator('header', { hasText: s.name }).waitFor(); }
  // A menu link begins with the number of its project, which the script does not say.
  if (s.do === 'menu') { await p.getByRole('navigation').getByRole('link', { name: new RegExp(`^\\d*\\s*${s.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).click(); await main.locator('h1').waitFor(); return p.waitForLoadState('networkidle'); }
  if (s.do === 'click') { const named = (role: string) => p.getByRole(role, { name: s.text }); return seen(named('button').or(named('link')).or(p.locator('summary', { hasText: s.text }))).click(); }
  if (s.do === 'tick') return p.getByLabel(s.text).check();
  if (s.do === 'type') return p.getByLabel(s.field, { exact: true }).fill(s.text);
  if (s.do === 'choose') { const list = p.locator('label', { hasText: s.field }).locator('select').first(), value = await list.locator('option', { hasText: s.text }).first().getAttribute('value'); return list.selectOption(value); }
  if (s.do !== 'look') return;
  const heading = s.under === null ? null : seen(main.getByText(s.under, { exact: true })); await heading?.scrollIntoViewIfNeeded();
  for (const text of s.texts) await waitFor(`"${text}"${s.under ? ` under "${s.under}"` : ''}`, () => heading
    // The nearest part of the page that holds the heading has to hold the text as well. The whole page does not count.
    ? heading.evaluate((h: Element, text: string) => { for (let e = h.parentElement; e && e.tagName !== 'MAIN' && !e.querySelector('h1'); e = e.parentElement) if (e.innerText.replace(/\s+/g, ' ').includes(text)) return true; return false; }, text)
    : main.innerText().then((all: string) => all.replace(/\s+/g, ' ').includes(text)), 10_000);
}

const problems: string[] = [];
try {
  await waitFor('the demo', async () => { if (demo.exitCode !== null) problems.push('The demo ended.'); return problems.length > 0 || out.includes('Press Ctrl+C'); }, 180_000); if (problems.length) throw Error(out);
  const password = JSON.parse(readFileSync(join(dir, 'env.json'), 'utf8')).demoPassword as string, browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  try {
    for (const [width, height] of [[1200, 900], [390, 844]] as const) {
      let p: Page, now: Step | undefined;
      // Each version of the script begins with nobody signed in.
      const fresh = async () => { p = await (await browser.newContext({ viewport: { width, height } })).newPage(); p.setDefaultTimeout(10_000); p.on('pageerror', (e: Error) => problems.push(`${width} px, ${now?.line}: ${e.message}`)); p.on('console', (m: any) => { if (m.type() === 'error' && !m.text().includes('401') && !m.location().url.endsWith('/open/people') /* With the sign-in page, that address is not there, which is how the portal knows. */) problems.push(`${width} px, ${now?.line}: ${m.text()}`); }); };
      for (const [i, s] of steps.entries()) {
        now = s; if (s.do === 'open') await fresh(); try { await take(p, s, password); } catch (e) { if (shots) await p.screenshot({ path: join(shots, `failed-${width}.png`), fullPage: true }); throw Error(`${width} px, "${s.part}", "${s.line}": ${(e as Error).message}`); }
        if (await p.evaluate(() => document.documentElement.scrollWidth > innerWidth)) problems.push(`${width} px, ${s.line}: the page scrolls sideways`);
        if (shots && steps[i + 1]?.part !== s.part) await p.screenshot({ path: join(shots, `${/^\d/.exec(s.part)?.[0] ?? 'short'}-${width}.png`), fullPage: true });
      }
      console.log(`${width} px: ${steps.length} steps done`);
    }
  } finally { await browser.close(); }
  if (problems.length) throw Error(problems.join('\n'));
} catch (e) { console.error((e as Error).message); process.exitCode = 1; } finally { demo.kill('SIGINT'); await over; rmSync(work, { recursive: true, force: true }); }
