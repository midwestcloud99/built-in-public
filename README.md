# Enterprise AI Platform

Seven modules of an enterprise AI platform on one API, one worker and one PostgreSQL database, behind one portal: funding an AI initiative, loading its data, answering from documents, controlling the models, letting an agent act, releasing a change, and keeping all of it accountable. Every organization, person and case in it is synthetic. No real model is connected: a small program started with the platform plays the model provider, and its answers are scripted.

## Why I built this

I asked for it myself. I wanted my developer profile to stand apart, and most portfolio answers to "how would you bring AI into a company without losing control of cost, data and accountability?" are a slide or a chat window. I wanted one that runs: a platform where each concern is a working module, and where every claim on a screen can be traced to a record in the database.

## What it is, in industry terms

The modules have plain names in the portal. For a technical reader, this is the established pattern behind each one, and the file to open first.

| | Module | The pattern | How it is done here | Open first |
|---|---|---|---|---|
| 1 | Executive Management | AI portfolio and value tracking | Business cases with stated assumptions, hours saved calculated in exact whole-number arithmetic, cost and payback from each initiative's plan, and scale, redesign or stop decisions kept with their evidence | `modules/executive/value.ts` |
| 2 | Data Platform | Medallion pipeline with entity resolution | Raw, cleaned and merged layers (bronze, silver, gold). Rows are matched on email, phone and trigram name similarity into one golden record per party; an uncertain pair waits for a person | `modules/data/matching.ts` |
| 3 | Knowledge Platform | Permission-aware retrieval with citations | PostgreSQL full-text search, filtered by what the asker may read before ranking, returning quoted passages with their source. A refusal and "nothing found" look the same to the asker | `modules/knowledge/search.ts` |
| 4 | AI Infrastructure | LLM gateway | A model catalog with second-person approval, routing by data label, size and price, a monthly budget and rate limit reserved in one database transaction, prompt inspection for secrets, planted instructions and decoys, and a record of every request | `modules/ai-infrastructure/gateway.ts` |
| 5 | Agent Platform | Agent orchestration with a human in the loop | Steps fixed in code with the model filling in one decision, least-privilege grants of tools and models per agent version, proposals that a person approves, and runs that resume after a crash | `modules/agents/runner.ts` |
| 6 | Engineering & DevOps | Release management with contract testing | The new API contract is compared with a pinned earlier one and each difference is graded breaking, compatible or not checked; a second person approves on that evidence | `modules/engineering/compare.ts` |
| 7 | Administration & Governance | RBAC, policy as code and separation of duties | Versioned policy decides every request, the requester can never be the approver, every decision is logged, and honey tokens catch an agent reading what it has no reason to read | `packages/security/policy.ts` |

Underneath all seven:

- **Multi-tenant isolation in the database.** PostgreSQL row-level security is forced on the tenant tables, so one company's rows are invisible to another's session whatever the application code does.
- **A transactional outbox and a leased job queue.** The worker takes jobs with a lease, and a job whose worker died is picked up again without repeating what was already done.
- **One contract.** Every route is declared with a schema, and the OpenAPI document is generated from those declarations.
- **Architecture decision records** for the choices above, in [`docs/adr`](docs/adr).

Where the pattern's name promises more than is built:

- **Retrieval-augmented generation is split and simulated.** Module 3 is the retrieval half and is lexical: there are no embeddings and no vector index. The answering agent in module 5 is the generation half, and its model is a scripted stand-in.
- **Retrieval quality is measured, and is not good enough yet.** On 60 test questions the search put the right passage first for 25 of the 40 answerable ones. Access control held in all 60. The figures are in [`modules/knowledge/EVALUATION.md`](modules/knowledge/EVALUATION.md).
- **The golden record is master data, not an ontology.** It is one clean record per party. Relationships between kinds of things, such as party, policy and claim, are not modelled.

## How I thought about it

I started from the order in which an organization actually meets these problems, and built one module for each:

1. **Money first.** Nothing gets funded without stated assumptions, and nothing scales without measured results.
2. **Then the data.** Every imported row has to be accounted for before anything downstream can be trusted.
3. **Then answers.** People may only get answers from documents they are allowed to read, with the source quoted.
4. **Then the models.** One gateway, so cost and exposure are controlled in one place.
5. **Then agents.** An agent acts only inside its limits, and a person approves each change.
6. **Then change.** A release is approved on evidence by someone other than its author.
7. **Then accountability.** Policy decides who may do what, and nobody approves their own work.

Two decisions shaped everything else. Rules that matter are enforced in the database, not only in the application, so a bug in a route cannot get around them. And the model provider is simulated, so every behaviour, including failure, is repeatable in a test.

## Testing the edges

Most of the tests are about what must not happen:

- Restricted text never reaches a model, even when a document is restricted after it was imported.
- Two requests arriving together cannot overspend the model budget.
- A person cannot approve their own change, by any route, including directly in the database.
- A planted decoy credential (a honey token) stops a request at the gateway and is recorded.
- A worker killed in the middle of a run picks up where it stopped without doing anything twice.

A security review of the finished code found three weaknesses, and all three are closed:

- Retiring a decoy took one person, while switching off the rule that watches for decoys took two. Now both take two.
- A question's text appeared in a list of runs that roles without access to the sources could read. It is now left out there.
- The local mode without sign-in would have answered a hostile web page that pointed a name of its own at the machine. It now answers only to its own address.

## What changed when I used it as the sponsor

I reviewed each screen as the executive sponsor who would have to use it, and changed what did not hold up:

- **Screens that explained became screens that show.** Early pages described what a module would do. Each is now a dashboard of figures computed from the platform's own records.
- **The executive page leads with money.** Committed spend, the payback date and the decisions waiting come first.
- **Open agent runs are coloured by age.** Anything waiting more than 30 minutes is flagged as stuck, because finished runs were not what an operator needed to see.
- **Budget and gateway are one view,** because spend only makes sense next to the requests that caused it.
- **Governance gained an agent-security section:** inspection rules and honey tokens, alongside roles and policy.
- **Four company profiles** (an insurer, a regional health system, a consumer goods company and a precision manufacturer) show the same platform under different vocabulary and data.

## Run it locally

Needs Node 22.19 or later on Linux, macOS or WSL. Docker is not required: `npm ci` downloads PostgreSQL 18, and `npm start` runs it in `.local`.

```
npm ci
npm start
```

Then open http://127.0.0.1:4310. `npm start` builds the portal, starts the database, applies the migrations, seeds the synthetic companies, and starts the API and the worker. Ctrl+C stops all of it.

```
npm run demo
```

plays a prepared story through all seven modules and leaves it running at http://127.0.0.1:4320, in a database of its own in `.demo`. [`docs/DEMO.md`](docs/DEMO.md) is a five-minute script for it. The script signs in as each person, so for it start the demo with `PLATFORM_SIGNIN=1 npm run demo`.

## Check it

```
npm run check
```

runs the type check (`tsc --noEmit`), builds the portal (`vite build`), and runs every test file on temporary PostgreSQL databases of their own. The tests start the real API and worker against those databases. It takes about eleven minutes.

## Deploy the read-only copy to Cloudflare

What can be hosted today is a read-only copy of the portal as static files. `npm run snapshot` records it from a running demo into `snapshot/`, and [`wrangler.jsonc`](wrangler.jsonc) serves that folder as Workers static assets, with no Worker script, no database and no model behind it.

```
npm run demo                                                      # terminal 1: leave it running
SNAPSHOT_URL=https://copy.example \
  PLAYWRIGHT_DIR=/a/folder/with/playwright-core npm run snapshot  # terminal 2: writes snapshot/
npx wrangler@4 login                                              # once
npm run deploy                                                    # npx wrangler@4 deploy
```

The snapshot needs a Chromium that Playwright can drive; Playwright is not a dependency of this project. Wrangler is not one either: `npm run deploy` fetches it with `npx`. `npx wrangler@4 deploy --dry-run` reads the configuration and the folder without uploading anything.

`SNAPSHOT_URL` is the address the copy will be served at. The portal on this computer asks search engines to stay away; the copy does not. Each of its pages has its own title, description and plain text for a reader that runs no script, and with `SNAPSHOT_URL` each also names its own address, and `robots.txt` and `sitemap.xml` point there. Without the variable those are left out, and the command says so.

The API, the worker and the database are not ported to Cloudflare. [`docs/HOSTING.md`](docs/HOSTING.md) says what the copy holds, what is checked each time it is made, and what stands between the rest and edge functions.

## The seven modules

| | Module | What it does |
|---|---|---|
| 1 | Executive Management | A sponsor's dashboard of the funded AI initiatives: cost, payback, decisions waiting, and figures counted from the platform's own records |
| 2 | Data Platform | Files from several source systems land exactly as received, are cleaned, and become one record per party |
| 3 | Knowledge Platform | A library of procedures with a search that returns only the passages the asker may read, quoted with their source |
| 4 | AI Infrastructure | One gateway in front of every model: approved models, data labels, inspection for secrets and planted instructions, a monthly budget, and a router that picks the cheapest model that fits |
| 5 | Agent Platform | Four agents sort work, answer from the library, recommend record matches and write the weekly brief, on request. Sorting can also run on a schedule |
| 6 | Engineering & DevOps | A release record with its evidence: type check, build, tests and a contract check, approved by a second person, with the way back written down |
| 7 | Administration & Governance | Roles, policy versions, approvals, a decision log, and agent security with honey tokens |

Each module's README under `modules/` says what is built and what is missing.

## What is not built

- No real model is connected, and no key for one is read anywhere. Every model answer is scripted, whatever name the model has in the catalog.
- Files are loaded by a person, not by a connector.
- The API and the worker run as Node processes on one computer. They are not ported to edge functions, and there is no queue, object storage or access gateway.
- Exceptions and access reviews, the fifth part of Governance, are not built.

## Using the portal

By default nobody signs in: the portal opens as a synthetic person of the company chosen under **Profile** in the top bar. The person follows the page: the admin on Administration & Governance, the operator on Agents, Data and Engineering, and the sponsor elsewhere. For this the server adds `GET /api/v1/open/people` and `POST /api/v1/open/session`, which are not in the contract and answer 404 when sign-in is on. Some dashboard buttons then act as another synthetic person of the company and come back, for example as the reviewer who approves what the admin asked for. The server checks each request as that person, but one human at the screen plays both. The server listens on this computer only. `PLATFORM_SIGNIN=1 npm start` brings the sign-in page back; the terminal prints the accounts and a password generated for your machine. Ctrl+C stops everything; data stays in `.local`. An open browser does not delay it: a request in progress gets 5 seconds, and a model call in progress is saved first. A large answer that a browser is still receiving is cut off at once, and the browser shows an error.

## Commands

| Command | Purpose |
|---|---|
| `npm run check` | Typecheck, build the portal, run all tests |
| `npm run demo` | A prepared story through all seven modules, with a five-minute script in [`docs/DEMO.md`](docs/DEMO.md). It has a database of its own in `.demo`, and pages of its own: it names their folder in `PLATFORM_WEB`. The API serves everything in the folder named there to anyone who can reach it, without sign-in, so never name one that holds anything else |
| `npm test` | Tests only, on a temporary database. `npm test -- tests/people.test.ts` runs only that file. A file is ended after 20 minutes; `TEST_FILE_MINUTES` changes that. A test file with a name that is not run (recognized by a plain import of `node:test`; an unusual import is missed), one that runs no test (skipped and todo do not count) and one that stops half way all make it fail |
| `npm run openapi` | Regenerate `packages/contracts/openapi.json` after a contract change |
| `npm run db:reset` | Delete local data (platform must be stopped) |
| `npm run snapshot` | Make a read-only copy of the portal as static files in `snapshot/`, recorded from a platform that is running here. Needs Playwright. See [`docs/HOSTING.md`](docs/HOSTING.md), which also says how `npm start` uses an external PostgreSQL instead of its own |
| `npm run deploy` | Upload `snapshot/` to Cloudflare as static files, as `wrangler.jsonc` describes. Runs `npx wrangler@4 deploy` and nothing else |
| `node --import tsx scripts/demo/check.ts` | Do every step of `docs/DEMO.md` in a browser. Needs Playwright, which is not a dependency |

Migrations and seeding run on every start and are safe to repeat.

## What a start adds

Besides the two organizations the tests use, `npm start` and `npm run demo` seed four invented companies, one for each market profile (`fixtures/markets.ts`, `fixtures/seed-markets.ts`, `apps/web/src/profiles.ts`). Their people and first policy are written to the database. Everything else is done through the API as those people, and is skipped when it is already there:

- a portfolio of initiatives, each with an owner, a hard cost, payback months, and a start and target date. These are the proposer's estimates (migration 036)
- a budget, approved models, and test requests, some of which leave the choice of model to the router
- six registered agents. **Four have a runner**: the one that sorts work, the one that answers a question from the knowledge library, the record matcher and the weekly P&L brief. Invoice checker and sales follow-up are entries in the register, and nothing runs them
- a file of work, procedures, party records from three source systems, two honey tokens, and a schedule that sorts two pieces of work every 30 minutes
- a release, with checks that `scripts/release-checks.ts` ran once on this computer: the typecheck, a trial build, and `tests/policy.test.ts` only. The release names the commit the folder is at, so a fresh clone gets one, and it says so if the folder has changes that are not in that commit. A copy without a git history of its own, such as a downloaded archive, has no commit to name and gets no release. `PLATFORM_RELEASE_CHECKS=0` leaves the checks and the release out

The API looks every 15 seconds for schedules that are due. A model's answers stay scripted, whatever name the model has in the catalog.

**If a start is refused**, it says why, changes nothing and prints the command that helps. It names a process only if that process is proven to belong to this data folder.

| It says | What happened |
|---|---|
| Already running | Another start uses this folder |
| Parts of an earlier one are running | Both `scripts/start.ts` and `scripts/stack.ts` were killed (`kill -9`). If only one of them is killed, the rest ends by itself |
| The database is incomplete | The very first start was cut short, also by a power cut. `npm run db:reset` begins again |
| The database cannot be used | It is damaged. The reason follows, and the start ends by itself. If it cannot be repaired, `npm run db:reset` begins again |
| The database was not stopped in order | After a restart of the computer, a number that PostgreSQL left behind can belong to another program, and PostgreSQL then refuses to start. If the platform was last started on this computer and no database uses the data, the start prints the command that deletes that one file. If it cannot be proven where it was last started, as in a folder from an earlier version, it says what to make sure of first. The data is kept: do not use `db:reset` for this |
| A port is in use | By another program. `PLATFORM_PORT` and `PLATFORM_DB_PORT` choose others |

`npm run db:reset` deletes the data in `.local`, or in the folder that `PLATFORM_DIR` names, and says which. It deletes nothing if it cannot be certain that nothing uses the data, for example because the command `ps` is missing, or because the platform was not stopped in order and was last started in another container or it is not known where. Outside Linux, where it was started is never known. It also deletes nothing if the files are not a platform's. One gap: a first start that is still setting up its database in another container is taken for one that was cut short. Starting is not guarded in this way, so do not start one folder from two containers: PostgreSQL does not always notice, and both would write to the same data.

## Walk through it

These steps use the sign-in page and the two organizations of the tests, so start with `PLATFORM_SIGNIN=1 npm start`.

1. Sign in as `sponsor@northline.example` and propose two initiatives.
2. Sign in as `reviewer@northline.example` and approve one.
3. Sign in as `operator@northline.example` and start a run on each. One completes; the other is refused and recorded.
4. Sign in as `auditor@northline.example`, open Administration & Governance and choose **All decisions** in the Decision log.
5. Restart with Ctrl+C and `PLATFORM_SIGNIN=1 npm start`. Both runs are still there.
6. Sign in as `operator@harborview.example`. None of those records are visible.

## Where things are

- `packages/contracts`: IDs, schemas, events, routes. Start here when building a module.
- `modules/README.md`: how to build a module.
- `apps/web/src/modules.ts`: the page of each module. `apps/web/src/infra.tsx` adds the Infrastructure section and the architect's notes that end every module page. They describe a design, and their "Next" lists name parts that are not built.
- `fixtures/seed.ts`: the two organizations of the tests. `fixtures/markets.ts` and `fixtures/seed-markets.ts`: the four invented companies.
- `packages/security/policy.ts`: the one policy decision function.
- `packages/persistence`: migrations, and `withTenant`, which every tenant query must use.
- `docs/adr/0001-foundation.md`: why it is built this way.
