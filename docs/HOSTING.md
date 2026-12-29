# Hosting: what exists, and what does not

The platform runs on one computer. The one part that can be hosted is a read-only copy of the portal as static files, and `npm run deploy` is the only command here that uploads anything.
This page says what is built toward a hosted demo, how each part is run, what each needs from you, and what is still missing.

The plan it works toward: a serverless Postgres for the data, edge functions for the portal and the API later, and a **public demo made of static files**, so that a visitor never
reaches the database or a model.

| Part | State |
|---|---|
| The platform against an external PostgreSQL | Built. Tested against a local database that the platform did not start. Never run against a hosted one |
| A static, read-only copy of the portal | Built. Opened in a browser with no platform behind it, and served locally by Wrangler from `wrangler.jsonc`. `npm run deploy` uploads it |
| The API and the worker as edge functions | Not built |
| A queue, object storage, an access gateway, real model providers | Not built |

## 1. The platform against an external PostgreSQL

Normally `npm start` runs a PostgreSQL of its own in `.local`. With four variables set, it starts no database and stops none. It uses the one they name.

```
PLATFORM_OWNER_DATABASE_URL='postgresql://OWNER:…@HOST/DATABASE?sslmode=require' \
PLATFORM_API_DATABASE_URL='postgresql://platform_api:…@HOST/DATABASE?sslmode=require' \
PLATFORM_WORKER_DATABASE_URL='postgresql://platform_worker:…@HOST/DATABASE?sslmode=require' \
PLATFORM_DEMO_PASSWORD='at least twelve characters' \
npm start
```

Put them in the environment of the one command, as above, or export them in a terminal you then close. Do not write them into a file in this folder.

| Variable | What it is |
|---|---|
| `PLATFORM_OWNER_DATABASE_URL` | The role that owns the tables. Used at each start to apply new migrations and to write the synthetic organizations, and by nothing that keeps running. **It must be a direct connection, not one through a connection pool:** the migration holds a lock for its whole session, and a pool that hands each statement to another connection breaks that |
| `PLATFORM_API_DATABASE_URL` | The role `platform_api`. Only the API process is given it |
| `PLATFORM_WORKER_DATABASE_URL` | The role `platform_worker`. Only the worker process is given it |
| `PLATFORM_DEMO_PASSWORD` | The password of every synthetic account, at least 12 characters. It is written, hashed, only for accounts that do not exist yet. Changing it later does not change accounts that are already there, and the start then reports that the companies' people could not sign in |

What a start does, in order: it checks the four variables, checks the two roles, applies the migrations through the owner's address, writes the synthetic organizations, checks the
two roles again, starts the API and the worker, and gives the four market companies their portfolios over HTTP, as a normal start does. The portal is at `http://127.0.0.1:4310`
(`PLATFORM_PORT` chooses another port). The API listens on this computer only. Ctrl+C stops the API, the worker and the simulated model provider. The database is left running.

**What it refuses, before it writes anything:**

- Only some of the four variables. It names the ones that are missing. With none of them, the database on this computer is used, as in any other start.
- A role for the API or the worker that is a superuser, may bypass row-level security (`BYPASSRLS`), or owns a table. Row-level security is what keeps one organization from reading
  another's records, and it does not hold such a role. Each role is asked about itself through its own address, so the check is about the connection that will really be used.
- Two of the three addresses naming the same role, or different databases.
- An address on another computer without `sslmode=require`, `verify-ca` or `verify-full`. All three are passed on as `verify-full`: the connection is encrypted and the server's
  certificate is checked against the certificate authorities this computer trusts. (The database library reads `require` that way today, and warns that a later version will stop
  checking the certificate for it. Stating `verify-full` keeps the check.) `uselibpqcompat`, which turns the check off, is refused. On this computer (`localhost`, `127.0.0.1`)
  no encryption is asked for.
- `PLATFORM_OPEN=1` with a database on another computer. See below.

**It never** sets or changes the password of a role, never creates a role or a database, and never writes a password or an address to a file or to what it prints. A refusal names
the variable and not its value, and what the database answers is passed on with every address and password taken out. The addresses are in the environment of the API and the worker
while they run, each its own, and nowhere else.

**Sign-in.** A normal start lets anyone at this computer act as any synthetic person, without a password. With an external database people sign in with
`PLATFORM_DEMO_PASSWORD`. `PLATFORM_OPEN=1` brings the open mode back, and only if all three addresses are on this computer.

**Other commands in this mode:**

| Command | With the four variables set |
|---|---|
| `npm run db:reset` | Refuses and does nothing. It deletes the folder of the database on this computer, and never touches an external one. Empty an external database with its own tools |
| `npm run demo`, `scripts/demo/check.ts` | Refuse and do nothing. The demo tells its story in a database of its own, which it may empty |
| `npm test` | Does not pass the four variables on, and says so. No test can reach an external database by accident |

`PLATFORM_RELEASE_CHECKS=0` leaves out the typecheck, build and tests that a start runs once, the first time a company needs a release for its Engineering page. Then a company that
has no release is not given one. It works with either kind of database.

**What it needs from you:** the three addresses and a demo password. The roles `platform_api` and `platform_worker` must exist, as ordinary roles with a password, before the
first migration runs, because the migrations grant rights to them by name.

**Tested:** `npm test -- tests/external.test.ts`. It starts a PostgreSQL the platform knows nothing about, makes an owner that is no superuser, an empty database and the two roles,
and then runs `scripts/start.ts` against it.

**Not tested, so not known:**

- A real hosted database. No connection to one was made. The encrypted path was checked only as far as the settings handed to the database library; no certificate was ever presented.
- The API and the worker through a connection pool. The API's work is in transactions and sets the organization for one transaction at a time, which is what a pool in transaction
  mode needs, but it was not run through one.
- A database that goes to sleep when idle. The worker asks for work four times a second and the API looks at its schedules every 15 seconds, so while the platform runs the database
  is never idle. On a free plan that counts hours of use, leaving the platform running uses them up. Stop it when it is not needed.

## 2. The public copy: static files

```
PLAYWRIGHT_DIR=/a/folder/that/has/node_modules/playwright-core npm run snapshot
PLAYWRIGHT_DIR=… npm run snapshot -- http://127.0.0.1:4310 --out /some/folder
SNAPSHOT_URL=https://copy.example PLAYWRIGHT_DIR=… npm run snapshot    # the address the copy will be served at
```

It needs a platform that is **running on this computer without sign-in** (`npm start` or `npm run demo`), and a Chromium that Playwright can drive (`CHROMIUM` names it if it is
not found). Playwright is not a dependency of this project. The address to record from is the first argument; without one it is `http://127.0.0.1:4320`, the demo. The result goes to
`snapshot/`, which git ignores, or to the folder after `--out`. A folder is emptied only if this command made it. It takes several minutes.

`SNAPSHOT_URL` is the address the copy will be served at, such as `https://copy.example`, with no path. With it every page names its own address (`<link rel="canonical">` and
`og:url`), `robots.txt` names the sitemap, and `sitemap.xml` is written. Without it those three are left out, and the command says so when it ends. Nothing else reads the variable.

What it does:

1. Builds the portal twice: as it is, and once with `VITE_SNAPSHOT=1`, which makes it read recorded answers and ask no server anything.
2. Opens every page for each of the four market companies in a browser, through a relay inside the command. The relay passes on what reads (`GET`) and the entering as a synthetic
   person, which is how the portal itself opens a page. **Everything else is refused at the relay, so the running platform is not changed.** It also presses every button on the module
   pages once, because some buttons only show another view, and that view asks for more.
3. Writes the answers the pages received to JSON files, one per company and person: the sponsor, the first operator and the admin, the three the portal opens its pages as.
   Writes the file of each page with its own title, description and text, and `robots.txt` and `sitemap.xml`. See "Found and quoted" below.
4. Looks through the finished folder for what must not be there, and deletes it again if anything is found.
5. Serves the folder from a plain file server with no platform behind it, and opens every page of every company again, pressing every button again.

What is in the folder (under 2 MB, 30 files):

| | |
|---|---|
| `index.html`, `assets/` | The portal. `index.html` is the start page, with its own title, description and text |
| `snapshot/people.json`, `snapshot/<company>/<role>.json` | The recorded answers |
| `platform/…/index.html` | The same page at each address the portal has, so that a page opens when its address is typed or reloaded. Each has the title, description and text of its own page |
| `404.html` | The same page again, for hosts that send it for an address they have no file for |
| `robots.txt` | Allows every reader everything, and names the sitemap if `SNAPSHOT_URL` was set |
| `sitemap.xml` | The start page and the seven module pages, by their full addresses. Only if `SNAPSHOT_URL` was set |
| `snapshot.json` | When it was recorded, what it is, and the address it was made for if one was given |

**What the copy does.** The seven module pages of each company, the profile picker, the page tabs and the light and dark button work as in the portal. The top bar says "Read-only
copy". Whatever would change something answers, in the place the page shows its problems: *This public copy is read-only, so nothing was changed.* If a page does not show a refusal
itself, the same words appear at the top of the page, so no button seems to have worked. A view that was not recorded, such as the page of a single run or the answer to a question
typed into the Knowledge page, says: *This public copy does not hold that record.* A recorded answer never changes, so the copy never asks again.

**Found and quoted.** The portal that `npm start` and `npm run demo` serve asks search engines to stay away (`noindex,nofollow` in [`apps/web/index.html`](../apps/web/index.html)), and its
page is empty until a script fills it. The copy is public, so the command takes that line out of every page it writes and puts in:

- a title and a description of its own. A module page is titled *Module name | Enterprise AI Platform*, and its description starts with the module's thesis. The names, the thesis and
  the approach come from [`apps/web/src/pages.ts`](../apps/web/src/pages.ts), which the portal shows them from too, and the portal names its tab the same way;
- Open Graph tags with the same title and description, a link to the author's site, and the page's own address if `SNAPSHOT_URL` was set. The address ends in a slash, because that is
  the one a static host answers a folder at;
- a `<noscript>` block with the heading of the page, the thesis and approach of a module, the list of the seven module pages as links, a sentence saying that this is a read-only copy
  with synthetic data and a simulated model, and links to the source code and to the page about the project. A reader or a crawler that runs no script gets that text. It does not get
  the recorded screens, which need the script.

**What is checked, every time it is made.** The command fails, and deletes the folder, if any file holds:

- a password from `.local/env.json` or `.demo/env.json` (also the folders in `PLATFORM_DIR` and `PLATFORM_DEMO_DIR`), or `PLATFORM_DEMO_PASSWORD` if it is set;
- the words `Set-Cookie`, or any session cookie that was used while recording. Those cookies exist only in the memory of the command and its browser;
- the real marker of a honey token;
- the address of an account outside the four companies;
- the word `noindex`.

It fails in the same way if a page has no title, no description or no text for a reader without scripts, if two pages have the same title, if a page does not name its own address
although `SNAPSHOT_URL` was set, or names one although it was not, or if `robots.txt` is missing or `sitemap.xml` is there without `SNAPSHOT_URL`.

It also fails if, opened from the plain file server, any page asks anything of another address, asks for anything under `/api/`, gets an answer that is not a success or asks for a record the copy does not hold, if a module page shows a problem before a button is pressed, if the tab of an opened page is not called what the file of that page says, if `robots.txt`, `sitemap.xml` or the plain text of a page is not answered by that server, or if no button says that the copy is read-only.

**Honey tokens.** The AI Infrastructure security view lists each decoy with its marker, the text the platform looks for in what is sent to a model. In the copy every marker is
replaced by one of the same shape with zeros for its random part, such as `sk-decoy-00000000000000000000000000000000` and `DECOY-000000000000`, wherever it appeared.

**Addresses of people.** The copy holds the account addresses of the four companies' people, 28 in all, because the Governance page of each company lists them on screen. They are
synthetic and end in `.example`. No account of another organization is in it. Other addresses in it belong to synthetic records, such as a supplier in the Data page.

**What a static host needs.** The portal's addresses look like `/platform/modules/data`, and it loads `/assets/…` and `/snapshot/…` from the top of the site. So the folder must be
served as the root of a site of its own, such as a subdomain, and not from a subfolder of another site. For an address that is typed or reloaded:

- The known addresses need nothing from the host: each has its own copy of the page in a folder. A host that adds a slash to such an address is expected, and the copy takes it off.
- For any other address there are two common ways. Either the host has a **rewrite rule** that answers every address it has no file for with `/index.html` and status 200, which is
  the better one. Or the host answers such an address with `/404.html` and status 404; the portal still opens and says the page is not there, but the status says "not found".

**What it needs from you:** a running local platform, a folder with `playwright-core`, and a static host to put the folder on. Make the copy again after the pages or
the data change. It is a picture of one moment.

### On Cloudflare

[`wrangler.jsonc`](../wrangler.jsonc) serves the folder as Workers static assets, as a site of its own, with no Worker script:

```
npm run snapshot          # with a demo running, as above
npx wrangler@4 login      # once
npm run deploy            # npx wrangler@4 deploy
```

- `assets.directory` is `./snapshot`.
- `html_handling` is `auto-trailing-slash`, the default: `/platform/modules/data` is sent on to `/platform/modules/data/`, which answers with the copy of the page in that folder, and the portal takes the slash off again.
- `not_found_handling` is `404-page`: an address with no file gets `404.html` with status 404, so the portal opens and says the page is not there, and a missing file under `/assets/` or `/snapshot/` is not answered with a page and status 200.
- `robots.txt` and `sitemap.xml` are files at the top of the folder, so they are served as they are. Cloudflare may put its own lines of comment in front of `robots.txt`.

Wrangler is not a dependency of this project. `npm run deploy` fetches it with `npx`.

**Checked by hand, once, locally:** `wrangler deploy --dry-run` reads the configuration and the folder, and `wrangler dev` answers `/` and `/platform/modules/data/` with the page, `/platform/modules/data` with a redirect to it, `/snapshot/people.json` with the file, and an unknown address with `404.html` and status 404.
**Not recorded here:** an upload. Nothing in this repository says whether or where the copy is deployed.

## 3. What is not built

- **The API as edge functions.** It is one long-running Node process. See the list below.
- **The worker.** It is a loop in a process of its own that asks the database for work four times a second. An edge function cannot be that loop. It needs a queue that calls it, or
  a schedule.
- **A queue.** Work waits in a table of the database, which the worker reads. Nothing else carries it.
- **Object storage.** Imported files and documents are rows in the database.
- **An access gateway.** Nothing stands in front of the API. It listens on this computer only, and the open mode has no sign-in at all.
- **Real model providers.** Every model answer is scripted, by a simulated provider inside the start command. No key for a real one is read anywhere.
- **Publishing anything but the static copy.** `npm run deploy` uploads the folder of static files and nothing else.

**What stands between the API and edge functions today:**

- It is built on a Node HTTP server and listens on a port. An edge function is handed one request at a time.
- It keeps a pool of up to ten open connections to PostgreSQL over TCP. Edge functions need the database's HTTP or WebSocket driver, or a connection pool in front of it.
- A clock in the process looks for due schedules every 15 seconds. Without a process, a scheduled call has to do that.
- It limits how much one organization may do at once with counters in the memory of the one process. Several instances would each count alone.
- Passwords are hashed with scrypt from Node's own library, which is slow on purpose and may not fit the time an edge function is given.
- It reads files when it loads: the built portal, a pinned contract, and saved evaluation results. Those would have to be bundled.
- Stopping in order, so that work in progress is saved, depends on signals to a process.
- The migrations and the seed read files and hold one connection for a whole session. They stay a command that is run from a computer, as now.

## Automated demo build

The demo Worker is separate from the résumé site Worker. Configure its Git integration for `built-in-public`, branch `main`, repository root, build command `npm run build:snapshot`, deploy command `npm run deploy`. The build starts an isolated synthetic platform, records and validates all four profiles, and produces only the static `snapshot/` directory; no live database, credentials or API are deployed. The canonical demo URL is `https://demo.bryan-wheeler.net`. Do not connect this build to the résumé Worker.
