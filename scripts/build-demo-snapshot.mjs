// Build only the public, synthetic, read-only snapshot. Deploying is a separate step.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, openSync, closeSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const root = mkdtempSync(join(tmpdir(), 'enterprise-demo-build-'));
const demoDir = join(root, 'demo');
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(CLOUDFLARE_|CF_|WRANGLER_|GITHUB_|GH_|PLATFORM_|VITE_|NPM_TOKEN$|NODE_AUTH_TOKEN$)/i.test(key)));
Object.assign(env, { PLATFORM_DEMO_DIR: demoDir, SNAPSHOT_URL: 'https://demo.bryan-wheeler.net' });
let demo;
let demoExited = false;
function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: 'inherit', ...options });
    child.once('error', reject);
    child.once('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(command + ' failed: ' + (code ?? signal))));
  });
}
try {
  if (!env.PLAYWRIGHT_DIR || !env.CHROMIUM) {
    const browserDir = join(root, 'browser');
    env.PLAYWRIGHT_DIR = browserDir;
    env.PLAYWRIGHT_BROWSERS_PATH = join(root, 'browser-cache');
    await run('npm', ['install', '--prefix', browserDir, '--no-save', '--package-lock=false', 'playwright-core@1.66.1']);
    await run(process.execPath, [join(browserDir, 'node_modules/playwright-core/cli.js'), 'install', 'chromium']);
    // Playwright resolves its browser path from the current process, not the child environment.
    process.env.PLAYWRIGHT_BROWSERS_PATH = env.PLAYWRIGHT_BROWSERS_PATH;
    const { chromium } = createRequire(join(browserDir, 'lookup.js'))('playwright-core');
    env.CHROMIUM = chromium.executablePath();
    const smoke = async () => {
      const test = await chromium.launch({ executablePath: env.CHROMIUM, args: ['--no-sandbox'] });
      await test.close();
    };
    try { await smoke(); } catch (error) {
      if (!String(error).includes('shared libraries') && !String(error).includes('dependencies')) throw error;
      console.log('Installing Chromium runtime dependencies in this isolated build environment.');
      await run(process.execPath, [join(browserDir, 'node_modules/playwright-core/cli.js'), 'install-deps', 'chromium']);
      await smoke();
    }
  }
  console.log('Starting isolated synthetic platform and release checks.');
  // The local server prints demo credentials. Keep its log private, not in shared build logs.
  const fd = openSync(join(root, 'demo.log'), 'w', 0o600);
  try {
    demo = spawn(process.execPath, ['--import', 'tsx', 'scripts/demo/main.ts'], { env, stdio: ['ignore', fd, fd] });
  } finally { closeSync(fd); }
  let demoError;
  demo.once('error', error => { demoError = error; demoExited = true; });
  demo.once('exit', () => { demoExited = true; });
  let ready = false;
  for (let i = 0; i < 480; i++) {
    if (demoExited) throw new Error('Synthetic platform stopped before readiness.' + (demoError ? ' ' + demoError.code : ''));
    try {
      const marker = JSON.parse(readFileSync(join(demoDir, 'demo.json'), 'utf8'));
      const response = marker.state === 'ready' && await fetch('http://127.0.0.1:4320/api/v1/open/people').catch(() => null);
      if (response && response.ok) { ready = true; break; }
    } catch { /* Wait until the marker and server are ready. */ }
    await sleep(1000);
  }
  if (!ready) throw new Error('Synthetic platform did not become ready in eight minutes.');
  console.log('Recording and validating public snapshot.');
  await run(process.execPath, ['--import', 'tsx', 'scripts/snapshot.ts']);
  const marker = JSON.parse(readFileSync('snapshot/snapshot.json', 'utf8'));
  const companies = readdirSync('snapshot/snapshot', { withFileTypes: true }).filter(x => x.isDirectory());
  if (marker.servedAt !== env.SNAPSHOT_URL || marker.companies.length !== 4 || companies.length !== 4) throw new Error('Expected four companies and the demo canonical URL.');
  const totals = companies.map(x => {
    const answers = JSON.parse(readFileSync(join('snapshot/snapshot', x.name, 'sponsor.json'), 'utf8'));
    const record = answers['/initiatives'];
    if (!record || record[0] !== 200 || record[1].items.length !== 5) throw new Error('Missing executive initiatives for ' + x.name);
    const committed = record[1].items.filter(i => i.status === 'approved').reduce((sum, i) => sum + (i.hardCostCents ?? 0), 0);
    if (committed <= 0) throw new Error('No approved investment for ' + x.name);
    return committed;
  });
  if (new Set(totals).size !== 4) throw new Error('Market committed investment totals are not distinct.');
  console.log('Verified all four synthetic market profiles. Snapshot ready for Wrangler deployment.');
} finally {
  if (demo && !demoExited) {
    demo.kill('SIGTERM');
    for (let n = 0; n < 30 && !demoExited; n++) await sleep(1000);
  }
  if (!demo || demoExited) rmSync(root, { recursive: true, force: true });
}
