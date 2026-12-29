// A public copy of the portal as static files: `npm run snapshot`. See docs/HOSTING.md.
//
//   PLAYWRIGHT_DIR=/a/folder/with/playwright-core [SNAPSHOT_URL=https://where.it.will.be] npm run snapshot -- [http://127.0.0.1:4320] [--out a-folder]
//
// It reads from a platform that is running on this computer without sign-in, and changes nothing there: the pages are opened through a relay in this process that passes on what reads
// (GET) and the entering as a synthetic person, and refuses everything else. What the pages were answered is written to files, and the portal is built once more so that it reads those
// files and asks no server anything. Nothing is published. Playwright is not a dependency of this project. CHROMIUM names the browser if it is not found.
//
// The copy is made to be found and quoted: unlike the portal that npm start serves, its pages do not ask search engines to stay away, and each has a title, a description and its text
// in plain HTML. SNAPSHOT_URL is the address the copy will be served at. With it every page names its own address, and robots.txt and sitemap.xml point there.
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { BUILT, MODULES as NAMED, SITE, STORY, titleOf } from '../apps/web/src/pages.ts';
import { PROFILES } from '../apps/web/src/profiles.ts';
import { MARKETS } from '../fixtures/markets.ts';
import { TENANTS } from '../fixtures/seed.ts';
import { ROOT } from './local.ts';

for (const event of ['SIGINT', 'SIGTERM', 'SIGHUP', 'exit']) process.removeAllListeners(event); // The database library, which comes with local.ts, listens too. No database is started here.
function stop(message: string): never { console.error(`\n${message}\n`); process.exit(1); }
const words = process.argv.slice(2), at = words.indexOf('--out'), out = resolve(at >= 0 ? words[at + 1] ?? stop('--out needs a folder.') : join(ROOT, 'snapshot'));
const base = (words.find((w, i) => !w.startsWith('--') && i !== (at < 0 ? -1 : at + 1)) ?? 'http://127.0.0.1:4320').replace(/\/+$/, '');
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base)) stop(`${base} is not a platform on this computer. The copy is recorded from one that runs here, such as http://127.0.0.1:4320.`);

/** The address the copy will be served at, without a slash at its end. The copy is the whole of a site, so it has no path. */
const site = (process.env.SNAPSHOT_URL ?? '').trim().replace(/\/+$/, '');
if (site && !/^https?:\/\/[^\s/?#"'<>&]+$/.test(site)) stop('SNAPSHOT_URL is not the address of a site, such as https://copy.example. The copy is served as the whole of a site, so the address has no path. Nothing was recorded.');

/** Whose page each one is. The portal decides this itself (roleFor in apps/web/src/main.tsx); here it only names the files. */
const MODULES: string[] = NAMED.map(m => m[0]);
/** The pages that are opened for every company, and that a static host must answer when one is opened by its address. */
const PAGES = ['/', '/platform', '/platform/decisions', ...MODULES.map(m => `/platform/modules/${m}`)];
const MADE = 'enterprise-ai-platform snapshot', MARKER = 'snapshot.json';
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml' };

// ---- The folder. Only one that this command made, or an empty one, is ever emptied.
if (existsSync(out) && readdirSync(out).length) {
  let made: unknown; try { made = JSON.parse(readFileSync(join(out, MARKER), 'utf8')).made; } catch { /* Not ours. */ }
  if (made !== MADE) stop(`${out} holds something this command did not make, so it was left alone. Move it, or name another folder after --out.`);
}

// ---- The browser.
if (!process.env.PLAYWRIGHT_DIR) stop('Set PLAYWRIGHT_DIR to a folder where playwright-core is installed. Nothing was recorded.');
const { chromium } = createRequire(join(process.env.PLAYWRIGHT_DIR, 'x.js'))('playwright-core');
const cache = join(homedir(), '.cache/ms-playwright'), kinds = [['chromium_headless_shell-', 'chrome-headless-shell-linux64/chrome-headless-shell'], ['chromium-', 'chrome-linux64/chrome']] as const;
const executablePath = process.env.CHROMIUM ?? (existsSync(cache) ? kinds.flatMap(([start, file]) => readdirSync(cache).filter(d => d.startsWith(start)).sort().reverse().map(d => join(cache, d, file))).find(existsSync) : undefined);
if (!executablePath) stop('Chromium was not found. Set CHROMIUM to its path.');
type Page = any; // Playwright's types are not here either.

// ---- The platform to record from.
const people = await fetch(`${base}/api/v1/open/people`).then(async r => r.ok ? (await r.json()).items as { email: string; name: string; role: string; organization: string }[] : null, () => undefined);
if (people === undefined) stop(`No platform answers at ${base}. Start one with npm start or npm run demo, or name another address.`);
if (!people) stop(`The platform at ${base} asks people to sign in, so its pages cannot be recorded. Start it without PLATFORM_SIGNIN=1, on this computer.`);
/** The people the portal enters as: for each company its sponsor, its admin and the first of its operators. Only their pages are recorded. */
const entered = MARKETS.flatMap(m => ['sponsor', 'operator', 'admin'].map(role => { const p = people.find(p => p.organization === m.name && p.role === role); return p ? { ...p, file: `${m.profile}/${role}` } : stop(`${m.name} has no ${role} at ${base}. Is it a platform with the four market companies?`); }));

// ---- What each page says of itself, to a search engine and to a reader that runs no script. The portal fills an empty page with a script, so without this they would get nothing.
const SOURCE = 'https://github.com/midwestcloud99/built-in-public', ABOUT = 'https://bryan-wheeler.net/projects/enterprise-ai-platform/', AUTHOR = 'https://bryan-wheeler.net/';
const WHAT = 'This is a read-only copy of the portal. Its data is synthetic, its model is simulated, and nothing here reaches a database or a model.';
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Where a page is on the site. A static host answers a page's folder at the address that ends in a slash, and sends the address without one on to it. */
const address = (path: string) => `${site}${path === '/' ? '' : path}/`;
const OTHER: Record<string, { description: string; text: string[] }> = {
  '/': { description: `A read-only copy of the ${SITE} portal: seven working modules on one API, one worker and one database, recorded with synthetic data and a simulated model.`,
    text: ['Seven modules of an enterprise AI platform on one API, one worker and one PostgreSQL database, shown for four fictional companies. Each module is there to prove one thing:'] },
  '/platform': { description: `The AI initiatives of four fictional companies and the runs started from them, in a read-only copy of the ${SITE} with synthetic data and a simulated model.`,
    text: ['The initiatives a company has proposed and approved, and the runs that were started from them.'] },
  '/platform/decisions': { description: `Who was allowed or refused which action, for what reason and under which policy version, in a read-only copy of the ${SITE} with synthetic data and a simulated model.`,
    text: ['Every access decision of the platform: the action, the person, the outcome, the reason and the version of the policy that decided.'] },
};
/** The page for an address: the built page with its own title and description, and its text for a reader without scripts. `path` is null for 404.html, which answers every address without a file. */
function pageFor(shell: string, path: string | null) {
  const at = STORY.findIndex(s => path === `/platform/modules/${s.slug}`), story = STORY[at], named = NAMED.find(m => m[0] === story?.slug), other = path === null ? undefined : OTHER[path];
  const title = path === null ? SITE : titleOf(path, true), heading = named ? named[1] : path === null ? 'Page not found' : path === '/' ? SITE : title.split(' | ')[0]!;
  const description = story && named ? `${story.proves} ${named[1]} is module ${at + 1} of ${STORY.length} in a read-only copy of the ${SITE}, with synthetic data and a simulated model.`
    : other?.description ?? `A read-only copy of the ${SITE} portal, with synthetic data and a simulated model.`;
  const text = story ? [`Thesis: ${story.proves}`, `Approach: ${BUILT[story.slug]}`] : other?.text ?? ['This address has no page in the copy.'];
  const url = site && path !== null ? address(path) : '';
  const head = [`<title>${esc(title)}</title>`, `<meta name="description" content="${esc(description)}">`, ...(url ? [`<link rel="canonical" href="${esc(url)}">`] : []), `<link rel="author" href="${AUTHOR}">`,
    `<meta property="og:type" content="website">`, `<meta property="og:site_name" content="${esc(SITE)}">`, `<meta property="og:title" content="${esc(title)}">`, `<meta property="og:description" content="${esc(description)}">`, ...(url ? [`<meta property="og:url" content="${esc(url)}">`] : [])].join('\n');
  const list = STORY.map((s, i) => `<li><a href="/platform/modules/${s.slug}/">${i + 1}. ${esc(NAMED.find(m => m[0] === s.slug)![1])}</a>${path === '/' ? `: ${esc(s.proves)}` : ''}</li>`).join('');
  const plain = `<noscript><h1>${esc(heading)}</h1>${text.map(t => `<p>${esc(t)}</p>`).join('')}${path === '/' ? '' : '<p>The seven modules:</p>'}<ol>${list}</ol><p>${WHAT} The pages themselves need JavaScript to show what was recorded.</p>`
    + `<p><a href="${SOURCE}">The source code</a>. <a href="${ABOUT}">About the project</a>.</p></noscript>`;
  const parts: [RegExp, string][] = [[/<meta name="robots"[^>]*>\s*/, ''], [/<title>[^<]*<\/title>/, head], [/<div id="root">/, `${plain}<div id="root">`]];
  return parts.reduce((html, [from, to]) => from.test(html) ? html.replace(from, () => to) : (() => { throw Error(`The built page has changed, and ${from} is no longer in it. See pageFor in scripts/snapshot.ts.`); })(), shell);
}

const run = (command: string, args: string[], env: NodeJS.ProcessEnv = process.env) => new Promise<{ ok: boolean; text: string }>(done => execFile(command, args, { cwd: ROOT, env, maxBuffer: 1e8 }, (e, stdout, stderr) => done({ ok: !e, text: stdout + stderr })));
const build = async (to: string, snapshot: boolean) => { const b = await run(join(ROOT, 'node_modules/.bin/vite'), ['build', 'apps/web', '--outDir', to, '--emptyOutDir', '--bypass-lock'], { ...process.env, VITE_SNAPSHOT: snapshot ? '1' : '' }); if (!b.ok) throw Error(`The pages could not be built.\n${b.text}`); };
const listen = (server: Server) => new Promise<string>(r => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(server.address() as { port: number }).port}`)));
const close = (server: Server) => new Promise<void>(r => { server.closeAllConnections(); server.close(() => r()); });
/** A file of the folder, or null. Never one outside it. */
const fileIn = (root: string, path: string) => { const f = normalize(join(root, decodeURIComponent(path))); return (f === root || f.startsWith(root + sep)) && existsSync(f) && statSync(f).isFile() ? f : existsSync(join(f, 'index.html')) && f.startsWith(root) ? join(f, 'index.html') : null; };
const body = (req: IncomingMessage) => new Promise<Buffer>(r => { const parts: Buffer[] = []; req.on('data', d => parts.push(d)); req.on('end', () => r(Buffer.concat(parts))); });

const work = mkdtempSync(join(tmpdir(), 'platform-snapshot-')), live = join(work, 'live'), made = join(work, 'made');
/** Path and query to status and answer, for each person by the name of their file. */
const recorded = new Map<string, Record<string, [number, unknown]>>(entered.map(p => [p.file, {}]));
/** The session of each person, by its cookie. They live in this process and in the browser it starts, and are in no file. */
const sessions = new Map<string, string>(), refusedHere: string[] = [], unknown = new Set<string>();
let server: Server | undefined, browser: { close: () => Promise<void>; newContext: (o?: object) => Promise<any> } | undefined;
try {
  console.log(`Building the pages, and opening them against ${base}.`);
  await Promise.all([build(live, false), build(made, true)]);
  // ---- The relay: the pages as they are, and every read passed on and written down.
  server = createServer(async (req, res) => {
    try {
      const url = req.url ?? '/', send = (status: number, type: string, data: string | Buffer, more: Record<string, string> = {}) => { res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', ...more }); res.end(data); };
      if (!url.startsWith('/api/')) { const f = fileIn(live, url.split('?')[0]!) ?? join(live, 'index.html'); return send(200, TYPES[extname(f)] ?? 'application/octet-stream', readFileSync(f)); }
      const cookie = req.headers.cookie ?? '', path = url.replace(/^\/api\/v1/, '');
      if (req.method === 'POST' && path === '/open/session') {
        const sent = await body(req), email = String(JSON.parse(sent.toString() || '{}').email ?? '');
        // Only as one of the twelve. A button that acts as someone else, such as the reviewer, does so to change something.
        if (!entered.some(p => p.email === email)) { refusedHere.push('POST /open/session, as someone whose page is not recorded'); return send(405, 'application/json', JSON.stringify({ error: { code: 'read_only', reason: 'read_only', message: 'Not passed on while a copy is recorded.', correlationId: '' } })); }
        const r = await fetch(`${base}${url}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base, 'idempotency-key': crypto.randomUUID() }, body: sent.toString() }), set = r.headers.get('set-cookie') ?? '';
        if (r.ok && set) sessions.set(set.split(';')[0]!, email);
        return send(r.status, 'application/json', await r.text(), set ? { 'set-cookie': set } : {});
      }
      // Nothing that could change the platform is passed on.
      if (req.method !== 'GET') { refusedHere.push(`${req.method} ${path}`); return send(405, 'application/json', JSON.stringify({ error: { code: 'read_only', reason: 'read_only', message: 'Not passed on while a copy is recorded.', correlationId: '' } })); }
      const r = await fetch(`${base}${url}`, { headers: { cookie } }), text = await r.text(), email = cookie.split(/; */).map(c => sessions.get(c)).find(Boolean), person = entered.find(p => p.email === email);
      if (person && path !== '/open/people') { try { recorded.get(person.file)![path] = [r.status, JSON.parse(text)]; } catch { unknown.add(`${path} did not answer with JSON`); } }
      send(r.status, r.headers.get('content-type') ?? 'application/json', text);
    } catch (e) { res.writeHead(502).end(String((e as Error).message)); }
  });
  const relay = await listen(server);
  browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
  /** Opens every page for every company. `look` is asked once each page has come to rest. */
  const visit = async (origin: string, look: (page: Page, company: (typeof MARKETS)[number], path: string) => Promise<void>, watch: (page: Page) => void = () => {}) => {
    for (const m of MARKETS) {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } }); await context.addInitScript((id: string) => { try { localStorage.setItem('platform.profile', id); } catch { /* No storage. */ } }, m.profile);
      const page = await context.newPage(); watch(page);
      for (const path of PAGES) {
        await page.goto(origin + path, { waitUntil: 'load' }); await page.locator('header .tenant', { hasText: m.name }).waitFor({ timeout: 20_000 });
        await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {}); await page.waitForTimeout(400); // A page that keeps asking, because work is going on, is taken as it is.
        await look(page, m, path);
      }
      await context.close();
    }
  };
  /** What a reader may open on a page without changing anything: the parts that are folded away, and the tabs. Each can ask for more. */
  const unfold = async (page: Page) => { for (const what of ['main details:not([open]) > summary', 'main [role=tab]:not([aria-selected=true])']) { const all = page.locator(what); for (let i = 0, n = Math.min(await all.count(), 40); i < n; i++) await all.nth(i).click({ timeout: 2000 }).catch(() => {}); } await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {}); await page.waitForTimeout(200); };
  /**
   * Every button of a page, pressed once, in the order they stand. Some only show another view, and that view may ask for more. The rest try to change something: while recording the
   * relay refuses them, and in the copy the page must say that it is read-only. Returns how many times that was said.
   */
  const press = async (page: Page, origin: string, path: string, said = '') => {
    let n = 0; const open = async () => { await page.goto(origin + path, { waitUntil: 'load' }); await page.locator('main h1, main h2').first().waitFor({ timeout: 20_000 }).catch(() => {}); await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {}); };
    for (let i = 0; i < 60; i++) {
      const all = page.locator('main button:visible:enabled:not(.metric-tile):not(.metric-close):not(.metric-explore)'); if (i >= await all.count()) break;
      await all.nth(i).click({ timeout: 1500 }).catch(() => {}); await page.waitForTimeout(said ? 600 : 300);
      const told = !!said && await page.locator('.problem', { hasText: said }).count() > 0; if (told) n++;
      if (told || new URL(page.url()).pathname.replace(/\/+$/, '') !== path || !await page.locator('main > *').count()) await open();
    }
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {}); return n;
  };
  const isModule = (path: string) => MODULES.some(x => path.endsWith(`/modules/${x}`));
  await visit(relay, async (page, _, path) => { await unfold(page); if (isModule(path)) await press(page, relay, path); });
  await close(server); server = undefined;
  if (unknown.size) throw Error(`The pages asked for something the copy cannot hold:\n${[...unknown].join('\n')}`);

  // ---- What is written. The markers of the honey tokens are decoys that the platform looks for in what is sent to a model. The copy keeps their shape and none of their letters.
  const markers = new Set<string>(), find = (v: unknown): void => { if (Array.isArray(v)) v.forEach(find); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (k === 'marker' && typeof x === 'string') markers.add(x); else find(x); } };
  for (const p of entered.filter(p => p.role === 'admin')) { // Asked outright, so that a marker is known even if no page happened to list it.
    const enter = await fetch(`${base}/api/v1/open/session`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base, 'idempotency-key': crypto.randomUUID() }, body: JSON.stringify({ email: p.email }) }), cookie = (enter.headers.get('set-cookie') ?? '').split(';')[0]!;
    sessions.set(cookie, p.email); const r = await fetch(`${base}/api/v1/modules/ai-infrastructure/security`, { headers: { cookie } }); if (r.ok) find(await r.json());
  }
  for (const r of recorded.values()) find(r);
  /** The same shape: every run of random letters and digits becomes zeros of the same length. */
  const placeholder = (marker: string) => marker.replace(/[0-9a-fA-F]{8,}/g, run => '0'.repeat(run.length));
  const plain = (text: string) => [...markers].sort((a, b) => b.length - a.length).reduce((t, m) => t.replaceAll(JSON.stringify(m).slice(1, -1), JSON.stringify(placeholder(m)).slice(1, -1)), text);
  rmSync(out, { recursive: true, force: true }); mkdirSync(join(out, 'snapshot'), { recursive: true });
  const requests = [...recorded.values()].reduce((n, r) => n + Object.keys(r).length, 0);
  writeFileSync(join(out, MARKER), JSON.stringify({ made: MADE, recordedAt: new Date().toISOString(), ...(site ? { servedAt: site } : {}), companies: MARKETS.map(m => m.name), pages: PAGES, answers: requests, honeyTokenMarkersReplaced: markers.size,
    note: 'A read-only copy. Every answer was recorded from a platform running on one computer with synthetic data. Nothing here reaches a database or a model.' }, null, 2));
  for (const f of readdirSync(made, { recursive: true, encoding: 'utf8' })) { const from = join(made, f); if (statSync(from).isFile()) { mkdirSync(join(out, f, '..'), { recursive: true }); copyFileSync(from, join(out, f)); } }
  // Everyone of the four companies, as the governance page of each already lists them. Only the twelve have a file of recorded answers.
  const listed = people.filter(p => MARKETS.some(m => m.name === p.organization)).map(p => ({ ...p, ...(entered.some(e => e.email === p.email) ? { file: entered.find(e => e.email === p.email)!.file } : {}) }));
  writeFileSync(join(out, 'snapshot/people.json'), JSON.stringify({ items: listed }));
  for (const [file, answers] of recorded) { mkdirSync(join(out, 'snapshot', file, '..'), { recursive: true }); writeFileSync(join(out, 'snapshot', `${file}.json`), plain(JSON.stringify(answers))); }
  // A page opened by its address: the one page at each address the portal has, each with its own title, description and text, and 404.html for a host that sends that for anything else.
  const shell = readFileSync(join(out, 'index.html'), 'utf8'), fileOf = (path: string | null) => path === null ? join(out, '404.html') : join(out, path, 'index.html');
  for (const path of [...PAGES, null]) { const to = fileOf(path); mkdirSync(join(to, '..'), { recursive: true }); writeFileSync(to, pageFor(shell, path)); }
  // Anyone may read and index the copy. The list of its pages needs their full addresses, so it is written only when the address of the site is known.
  const listed7 = ['/', ...MODULES.map(m => `/platform/modules/${m}`)], day = new Date().toISOString().slice(0, 10);
  writeFileSync(join(out, 'robots.txt'), `User-agent: *\nAllow: /\n${site ? `\nSitemap: ${site}/sitemap.xml\n` : ''}`);
  if (site) writeFileSync(join(out, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${listed7.map(p => `  <url><loc>${esc(address(p))}</loc><lastmod>${day}</lastmod></url>`).join('\n')}\n</urlset>\n`);

  // ---- What must not be in it.
  const read = (file: string) => { try { return Object.values(JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>).filter(v => typeof v === 'string' && v.length >= 8); } catch { return []; } };
  const forbidden = new Map<string, string>([['Set-Cookie', 'a cookie header'], ['set-cookie', 'a cookie header'], ...[...sessions.keys()].flatMap(c => [[c, 'a session cookie'], [c.split('=')[1] ?? c, 'a session cookie']] as [string, string][]), ...[...markers].map(m => [m, 'the marker of a honey token'] as [string, string]),
    ...[join(ROOT, '.local/env.json'), join(ROOT, '.demo/env.json'), ...(process.env.PLATFORM_DIR ? [join(process.env.PLATFORM_DIR, 'env.json')] : []), ...(process.env.PLATFORM_DEMO_DIR ? [join(process.env.PLATFORM_DEMO_DIR, 'env.json')] : [])].flatMap(read).map(s => [s, 'a password of a platform on this computer'] as [string, string]),
    ...(process.env.PLATFORM_DEMO_PASSWORD ? [[process.env.PLATFORM_DEMO_PASSWORD, 'the password of the synthetic accounts'] as [string, string]] : [])]);
  const files = readdirSync(out, { recursive: true, encoding: 'utf8' }).filter(f => statSync(join(out, f)).isFile()), found: string[] = [];
  // Addresses of accounts: those of the four companies are on their own pages. Nobody else's account may be named. Other addresses are synthetic records, such as a supplier's.
  const accounts = new Set([...people.map(p => p.email), ...TENANTS.flatMap(t => t.users.map(u => u.email))]), allowed = new Set(MARKETS.flatMap(m => m.users.map(u => u.email)));
  for (const f of files) {
    const text = readFileSync(join(out, f), 'utf8');
    for (const [s, what] of forbidden) if (s && text.includes(s)) found.push(`${f} holds ${what}`);
    if (f.startsWith('snapshot' + sep)) for (const email of new Set(text.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? [])) if (accounts.has(email) && !allowed.has(email)) found.push(`${f} holds the address of an account outside the four companies: ${email}`);
  }
  // And what every page must have, to be found and to be told from the others.
  const tag = (html: string, what: RegExp) => (what.exec(html)?.[1] ?? '').trim(), titles = new Map<string, string>();
  for (const f of files) if (/noindex/i.test(readFileSync(join(out, f), 'utf8'))) found.push(`${f} asks search engines not to index it (noindex)`);
  for (const path of [...PAGES, null]) {
    const html = readFileSync(fileOf(path), 'utf8'), name = path ?? '/404.html', title = tag(html, /<title>([^<]*)<\/title>/); if (path) titles.set(path, title);
    if (!title) found.push(`${name} has no title`); if (!tag(html, /<meta name="description" content="([^"]*)">/)) found.push(`${name} has no description`);
    if (!/<noscript><h1>[^<]+<\/h1><p>[^<]+<\/p>/.test(html)) found.push(`${name} has no text for a reader without scripts`);
    if (site && path && tag(html, /<link rel="canonical" href="([^"]*)">/) !== address(path)) found.push(`${name} does not name its own address`);
    if (!site && /rel="canonical"|og:url/.test(html)) found.push(`${name} names an address, and none was given`);
  }
  const own = MODULES.map(m => titles.get(`/platform/modules/${m}`)); if (new Set(own).size !== MODULES.length) found.push(`two module pages have the same title: ${own.join(', ')}`);
  if (new Set(titles.values()).size !== titles.size) found.push('two pages have the same title');
  if (!existsSync(join(out, 'robots.txt')) || existsSync(join(out, 'sitemap.xml')) !== !!site) found.push('robots.txt or sitemap.xml is not as it should be');
  if (found.length) { rmSync(out, { recursive: true, force: true }); throw Error(`The copy was deleted again, because it held what it must not:\n${[...new Set(found)].join('\n')}`); }

  // ---- The copy, opened with no platform behind it: a plain file server that knows nothing of the portal and answers 404.html for what it has no file for.
  // Like many hosts, it sends a reader from a folder's address to the same address with a slash before it answers with the page in that folder.
  server = createServer((req, res) => { const path = (req.url ?? '/').split('?')[0]!, f = fileIn(out, path), file = f ?? join(out, '404.html'); if (f && !path.endsWith('/') && f !== join(out, decodeURIComponent(path))) { res.writeHead(301, { location: `${path}/` }); return void res.end(); } res.writeHead(f ? 200 : 404, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }); res.end(readFileSync(file)); });
  const copy = await listen(server), wrong: string[] = []; let refusals = 0;
  await visit(copy, async (page, m, path) => {
    const where = `${m.name}, ${path}`, tab = await page.title();
    if (tab !== titleOf(path, true)) wrong.push(`${where}: the tab is called "${tab}" and the file of the page says "${titleOf(path, true)}"`);
    if (!isModule(path)) return;
    if (path === '/platform/modules/executive') {
      const collapse = page.getByRole('button', { name: 'Collapse module navigation' });
      await collapse.click();
      if (await page.locator('.layout.nav-collapsed').count() !== 1 || await page.locator('#module-links a').count() !== MODULES.length) wrong.push(`${where}: compact module navigation did not retain its links`);
      const expand = page.getByRole('button', { name: 'Expand module navigation' });
      if (await expand.getAttribute('aria-expanded') !== 'false') wrong.push(`${where}: compact module navigation has incorrect accessibility state`);
      await expand.click();
      if (await page.locator('.layout.nav-collapsed').count() !== 0) wrong.push(`${where}: module navigation did not expand`);
    }
    // Read-only drill-downs are tested independently so a modal cannot block the other button checks.
    const tabStrip = page.locator('.module-tabs');
    if (await tabStrip.count()) {
      const attached = await tabStrip.evaluate((strip: HTMLElement) => {
        const active = strip.querySelector<HTMLButtonElement>('button[aria-pressed=true]');
        const panel = strip.nextElementSibling as HTMLElement | null;
        if (!active || !panel?.classList.contains('module-tab-panel')) return false;
        const tabStyle = getComputedStyle(active), panelStyle = getComputedStyle(panel);
        return Math.abs(active.getBoundingClientRect().bottom - panel.getBoundingClientRect().top) <= 2
          && tabStyle.backgroundColor === panelStyle.backgroundColor
          && tabStyle.borderBottomColor === panelStyle.backgroundColor;
      });
      if (!attached) wrong.push(`${where}: selected tab is not attached to its content panel`);
    }
    const tiles = page.locator('main .metric-tile');
    for (let i = 0, count = await tiles.count(); i < count; i++) {
      const tile = tiles.nth(i);
      if (await tile.locator('small').count()) wrong.push(`${where}: KPI has inline explanatory text`);
      await tile.click();
      const dialog = page.locator('.metric-dialog[open]');
      if (await dialog.count() !== 1 || !await dialog.locator('.metric-detail').count()) wrong.push(`${where}: metric detail did not open`);
      await dialog.getByRole('button', { name: 'Close metric details' }).click();
      if (await page.locator('.metric-dialog[open]').count()) wrong.push(`${where}: metric detail did not close`);
    }
    if (path === '/platform/modules/data') {
      await tiles.first().click();
      await page.getByRole('button', { name: 'View file imports' }).click();
      if (await page.getByRole('button', { name: 'File imports', exact: true }).getAttribute('aria-pressed') !== 'true') wrong.push(`${where}: file imports drill-down did not navigate`);
      await page.getByRole('button', { name: 'Overview', exact: true }).click();
    }
    await unfold(page); if (await page.locator('.problem').count()) wrong.push(`${where}: shows a problem: ${(await page.locator('.problem').first().innerText()).slice(0, 200)}`); if (!await page.locator('main h1, main h2').count()) wrong.push(`${where}: shows no page`);
    refusals += await press(page, copy, path, 'This public copy is read-only');
  }, page => {
    page.on('request', (r: any) => { const u = new URL(r.url()); if (u.origin !== copy || u.pathname.startsWith('/api/') || r.method() !== 'GET') wrong.push(`asked ${r.method()} ${u.origin === copy ? u.pathname : r.url()}`); });
    page.on('response', (r: any) => { if (r.status() >= 400) wrong.push(`${r.status()} for ${new URL(r.url()).pathname}`); });
    page.on('console', (c: any) => { if (c.text().startsWith('Not in this copy')) wrong.push(c.text()); }); page.on('pageerror', (e: Error) => wrong.push(`a page failed: ${e.message}`));
  });
  // And one address that has no file of its own, which the host answers with 404.html: the portal still opens, and says the page is not there.
  { const context = await browser!.newContext(), page = await context.newPage(); await page.goto(`${copy}/platform/modules/none`); if (!await page.getByText('Page not found').waitFor({ timeout: 15_000 }).then(() => true, () => false)) wrong.push('an address without a file does not open the portal'); await context.close(); }
  // What a reader without scripts and a search engine ask for, from the same plain server.
  for (const [path, needed] of [['/robots.txt', 'User-agent: *'], ...(site ? [['/sitemap.xml', `<loc>${site}/</loc>`]] : []), ['/platform/modules/data/', '<noscript><h1>Data Platform</h1>']] as [string, string][]) { const r = await fetch(copy + path); if (r.status !== 200 || !(await r.text()).includes(needed)) wrong.push(`${path} is not answered as it should be`); }
  if (!refusals) wrong.push('no button that would change something said that the copy is read-only');
  if (wrong.length) throw Error(`The copy in ${out} does not stand alone:\n${[...new Set(wrong)].join('\n')}`);
  const bytes = files.reduce((n, f) => n + statSync(join(out, f)).size, 0);
  console.log(`\nThe copy is in ${out}: ${files.length} files, ${(bytes / 1024).toFixed(0)} KB.`);
  console.log(`${requests} recorded answers for ${MARKETS.length} companies. ${markers.size} honey-token markers were replaced by zeros of the same shape.${refusedHere.length ? ` ${refusedHere.length} requests that would have changed something were not passed on.` : ''}`);
  console.log(`It was opened with no platform behind it: every page of every company, and every button on the module pages pressed once. Nothing was asked of any server but its own files, and ${refusals} buttons that would change something said that the copy is read-only. Nothing was published.`);
  console.log(`Each of its ${PAGES.length} pages has a title, a description and its text in plain HTML, and none asks search engines to stay away. ${site ? `Each names its own address under ${site}, and robots.txt and sitemap.xml point there.` : 'SNAPSHOT_URL was not set, so no page names a canonical address, robots.txt names no sitemap and sitemap.xml was not written. Set it to the address the copy will be served at.'}`);
} catch (e) { console.error(`\n${(e as Error).message}\n`); process.exitCode = 1; } finally { await browser?.close().catch(() => {}); if (server) await close(server); rmSync(work, { recursive: true, force: true }); }
