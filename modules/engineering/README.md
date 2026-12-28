# Engineering and DevOps

Status: **built; it deploys nothing.** A check of whether a new version of the API breaks its callers, a record of who approved which version on what evidence, and a plain statement of what undoing it would take.

**Nothing is deployed from here.** Approving a release only records a decision. The module calls no build service, GitHub or cloud, and never runs git or any other command. No hosted pipeline exists.

Everything runs on one computer: the database, the simulated provider, the API and the worker. **The hosting table on the page is a plan.** It names kinds of service (static files at the edge, edge functions, a message queue, serverless Postgres, object storage, an access gateway, an AI gateway) and no vendor's product. Only the first exists, as a read-only copy of the portal (`docs/HOSTING.md`). None of the rest does.

The page opens on a dashboard, and a start runs release checks of its own. Both are described below.

| Who | Can |
|---|---|
| Operator | Propose a release, report results for one, take back their own |
| Reviewer | Approve or turn down a release |
| Everyone in the organization | See releases and compare contracts |

## What the page shows

The portal opens on a dashboard (`design.tsx`): the newest release with the checks reported for it, what undoing it would take, the earlier releases, a picture of where the platform runs today, and the hosting plan. All of it is read from the routes below. The tab **Release checks** is the page described here (`page.tsx`).

- **What a change breaks.** It opens on a real pair: the contract from before this module and the one running now. For each breaking change it shows the values callers know beside those they may not, and one square for every route of the API. The same facts are in a table.
- **The path of a release:** proposed, checks reported, approved by someone else, and deployment, which is always shown as not done here.

Both are drawn from the two contracts and the release's own record.

## Contract comparison

`compare.ts` compares two OpenAPI 3.1 files. A request may start to accept more. An answer may not start to promise less.

- **Breaks callers:** for example a removed route, a new required request field, a tighter limit, an answer that may now be null, or a new value in a list that an answer uses.
- **Not checked:** anything it does not understand or cannot decide, such as `oneOf`, a changed pattern or format, a changed default, or a new error answer. A person has to look.
- **A reference counts by what it leads to**, anywhere in the file and through any number of steps. One that leads to another file, or that this check cannot follow, is never taken as unchanged. That includes a part of a schema with its own `$id`, and a name in a `discriminator` that is not a schema of the file. A `discriminator` can name any schema, so a change to one of them counts.
- **Compatible:** everything else that changed, such as a new route or a new field in an answer. Callers are expected to ignore fields they do not know.

To compare two files yourself:

```
npx tsx modules/engineering/compare-files.ts <old.json> <new.json>
```

It ends with 0 if nothing breaks callers, 1 if something does, 2 if only a person can tell, and 3 if a file cannot be read.

**A test compares our contract with a pinned one.** `pinned/contract-1.6.0.json` is `packages/contracts/openapi.json` as it was before this module. The test lists each change since then that someone has judged. If it finds anything else, the test fails until the contract is fixed or a new one is pinned.

A contract can only describe what is in the file. Rules that code checks beyond it, such as "tests passed only if none failed", are not compared.

## Release records

A candidate names a full commit ID, the contract this server serves with its SHA-256, and the database changes applied. The database adds evidence of both itself. **The commit ID is what a person typed.** The page shows a command that checks it: the contract file at that commit should have the recorded hash.

- **Reported results are labelled** with the person's name and "not checked by the platform". The latest tests, typecheck and build must all be reported as passed.
- **The approver cannot have worked on it.** That covers the author and everyone who reported a result, whatever their role is later.
- **Approval names every piece of evidence that was read**, and a hash of everything else on the page. If anything was added or changed, it has to be read again.
- **A contract that breaks callers, or might,** needs the author to say what callers must do, and the approver to accept it explicitly.
- **Each candidate is compared with the latest approved release.** If another is approved first, it has to be proposed again. The first release has nothing to be compared with, and says so.
- **"Latest" goes by a number the database gives to each decision**, not by the clock, which can step back.
- **A failed other check**, such as a security scan, does not stop an approval. The approver sees a warning.
- **A decision is final**, and nothing in a record is changed or deleted.
- **The database keeps the main rules too**, against the API's own login: a decided release stays decided, its approver did not report evidence, and nobody can add evidence as the platform. It cannot tell whether the API names the right person.
- One person can have 5 open candidates, and report 30 results for each release.

## Release checks at a start

The first time a seeded company has no release, the start runs three checks on this computer and reports them (`scripts/release-checks.ts`, called by `scripts/stack.ts`). This is outside the module, which still runs nothing itself.

- **What runs:** the typecheck, a trial build of the portal into a temporary folder, and one test file, `tests/policy.test.ts`. **Not the whole suite.** The note on the result says so.
- **The commit** is the one this folder is in. If the folder has changes that are not in the commit, the note says that too. A copy without a git history of its own has no commit to name, so it gets no release.
- **They run once for each start**, and the result is used for every company. A stop ends them at once.
- **They are reported through the API as the company's operator**, so the page shows that person's name and "not checked by the platform", as for any reported result. The platform does not know that a script typed them in.
- **The company's reviewer approves** only if all three passed and the contract comparison shows nothing that breaks callers. Otherwise the release stays proposed.

A release made this way proves that those three commands ended well on this computer at that start. It does not prove that the full tests pass, and nothing is deployed.

## Undoing a release

Every release shows the version that would be restored and what stands in the way. The platform cannot restore anything itself. The database changes are read from this database each time, so one applied after the proposal shows, and an earlier reading no longer counts.

- **Database changes cannot be undone.** There are no scripts that reverse them, and the platform makes no backups.
- **Versions with contract 1.8.0 or later ignore policy actions they do not know**, so people keep the rest of their access. **A policy drafted while the older version runs leaves the newer actions out**. The page names them and the person must confirm, but only from contract 1.13.0 on: older versions leave them out without saying so. Coming forward again does not bring them back.
- **A version before 1.8.0 refuses almost everything** when the active policy names actions it does not know, which happens after any module adds some. A reviewer must first restore an earlier policy. If there is none, people cannot work until someone repairs the policy in the database.
- **After restoring an earlier policy, starting the new version again does not bring the newer actions back.** A database change adds them only once, so nobody could propose or approve a release. The policy page (Administration, Policies) names what is missing and offers a draft with the roles it had before. An admin saves it, and a reviewer has to activate it.
- Going back also takes away parts of the API that callers may already use.

This was tried by hand, once, with an older version of the code and the database of this version:

| Database | Result |
|---|---|
| Created by the older version, then upgraded | It started on the newer database. Reading runs was refused with `policy_invalid`. After a reviewer restored policy version 1, the saved run could be read again. |
| Created by this version | It started, and reading runs was refused. There was no earlier policy to restore. |

The release tests of an earlier version, with contract 1.9.0, also passed on a new database made by this version's migrations. That is not a trial of going back with real records.

## Tests

`compare.test.ts` checks the comparison against answers written by hand. It also makes 4,000 random pairs of schemas and compares each as a request and as an answer. They use every keyword the check reads, number formats, references (also for the names of a record) and nesting. Ajv decides which of 30 values fit each schema, so the judge is not the code under test. The test fails if a value stops fitting and the check calls the pair compatible. Ajv is already installed because Fastify uses it, and the test finds it through Fastify, so it is not a new dependency. For answers, fields that were never described do not count, because callers are expected to ignore them. `releases.test.ts` uses the real API on a private database. `visuals.test.ts` checks that the path of a release says how many tests were skipped.

## Not built, and known gaps

- **Service health, incidents, deployment history and delivery metrics.** The platform does not keep the records they would need.
- Scenario S19, a failed release that is noticed and undone, as a repeatable test. The trial above was by hand and had no failing health check.
- Also not built: a container build, telemetry export, a trace view, a pipeline definition and an operator runbook.
- Evidence reported by a machine under its own name. That needs an identity for a build service. The checks a start runs are reported in the name of a synthetic operator.
- Hosting of the API, the worker or the database. Only the read-only copy of the portal can be hosted (`docs/HOSTING.md`). The rest of the plan on the page has not been tried.
- A link from a run to the release it ran on (scenario S22).
- Comparing a contract file through the page. Only contracts this platform has served, and the pinned one, are offered there.
- Comparing `oneOf`, `allOf`, references to another file, and content that is not JSON. Changes there are reported as not checked.
- Two database sessions that go around the API's lock could add evidence while a release is being approved.
- **A very large contract can keep the API busy for about 2 seconds for each comparison**, and longer on a busy computer. A comparison stops after 200,000 steps or 2 seconds, and what is left is "not checked", with the limit that was reached. The page then says it is not known what going back would break, instead of giving a number that is too low. The 20 finished comparisons used last are kept in memory, so those pairs are not compared again while the server runs. Six contracts of 65 to 160 KB, made by hand to cost as much as possible, took 0.4 to 1.3 seconds. Ours takes about 0.05.
- No check with a screen reader.
