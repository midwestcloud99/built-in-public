# Administration & Governance

Status: **four of five parts built.** They are people and the stop switch, policies, the agent register, and approvals. The fifth, exceptions and access reviews, is not built.

The page opens on an overview, which also shows the inspection rules and honey tokens of the model gateway. They are described under "Inspection rules and honey tokens".

| Who | Can |
|---|---|
| Admin | Invite, change roles, suspend people and agents, draft policies, stop, resume what someone else stopped. Switch an inspection rule on, ask for one to be switched off, plant honey tokens and ask for one to be retired |
| Reviewer | See people and policies, activate someone else's draft, restore an earlier policy when none is readable, accept the risk of an agent, activate and suspend agents, approve or reject single changes, stop, resume what someone else stopped. Approve someone else's request to switch an inspection rule off or to retire a honey token |
| Operator | Register agents and record their test results, suspend agents |
| Sponsor | Register agents and record their test results |
| Auditor | See people and policies |

Everyone can see agents and the approvals they asked for. Reviewers, admins and auditors see all approvals. An active policy can change who drafts and activates policies, and who registers, accepts and activates agents, and who decides approvals. No policy can let an admin or operator approve or activate anything. The rest is fixed.

## How it behaves

- **Invitations** last 72 hours and work once. The admin's browser makes the secret and sends only its hash, so the server cannot rebuild a link. No email is sent.
- **Suspending** signs the person out and stops their queued work. They return only through a new invitation, with a new account. The old one keeps its records and cannot be used again.
- **Changing a role** signs the person out.
- **Stopping** refuses new work and cancels queued work, which does not restart by itself. Reading, suspending, stopping and resuming still work.
- **Policies** say which roles may use each action. A draft is tested, then activated by someone other than its author, and applies at once. Drafts made before the last change are refused. Going back to an earlier policy also takes a draft and a second person. The rules are in [ADR 0003](../../docs/adr/0003-policies.md).
- **Agents** are registered as versions that never change. Test results are recorded against a version, and someone who neither wrote nor tested it activates it. Suspending takes effect at once, and only a new version, tested and approved afterwards, can bring the agent back. The rules are in [ADR 0006](../../docs/adr/0006-agent-register.md).
- **Approvals** cover one exact change for 30 minutes, once. The run waits meanwhile. If anything it rests on changes first, it cannot be used. Text from a record that becomes restricted is removed. The rules are in [ADR 0007](../../docs/adr/0007-approvals.md).
- **With no readable policy**, almost everything is refused. The lists of people, policies and agents, suspending, stopping, resuming, and restoring an earlier policy still work.
- Every change writes a decision and an event. A refused change writes one decision, except an invalid request, which is refused before any decision, and a request without a session.

## Inspection rules and honey tokens

The rules are enforced at the model gateway, and their code and routes belong to AI Infrastructure (`modules/ai-infrastructure/inspection.ts`, its README, migrations 037, 043 and 045). This module's overview shows them, because they are part of how the platform is governed: whoever may read the policy sees them, and whoever may draft a policy changes them.

- **Three rules** look at every text before it may go to a model: the marker of a planted honey token, a key or token in a usual form, and text that gives its reader orders. A rule refuses the request and never changes the text.
- **A honey token** is a marked string that opens nothing. An admin plants one and puts its marker where no task has a reason to read. A request that carries it is refused, and the token counts the touch.
- **Switching a rule off takes two people**, as a policy does: one asks, and a different person who may activate policies approves. Until then the rule inspects. Switching a rule on is at once.
- **Retiring a honey token takes the same two people**, because it stops the gateway looking for that marker. Until the second person approves, the token is looked for.
- **Every refusal is an access decision**, in the list with all the others.

**What this leaves open:**

- The rules are patterns. An instruction in other words or another language passes. So does a secret in a form that is not listed, such as a plain password, and a decoy that was changed by one character.
- A honey token says that a text with its marker was on its way to a model. It does not say who read the place where it was planted, and reading without a model request touches nothing.
- Only what is sent to a model is inspected, not what a model answers.
- No real model is connected, so none of this has met a real attack. The refusals on the page come from texts that were written to be refused.
- The table "Threats and what answers them" on the page is written by hand. It names controls; it is not a test of them.

## Where things are

The portal opens on an overview (`design.tsx`), which reads the routes of this module, the list of decisions and the gateway's security route. The tab **Controls** is the page where things are changed (`page.tsx`).

`contract.ts` has the request and response shapes, `index.ts`, `policies.ts`, `agents.ts` and `approvals.ts` the routes, `page.tsx`, `policies.tsx`, `agents.tsx` and `approvals.tsx` the screen. Permission rules are in `packages/security/policy.ts` and writes in migrations 004 to 006, 009, 013, 015 and 025. The worker asks for approvals and uses them (`apps/worker/worker.ts`). All are owned by the foundation.

## Tests

`governance.test.ts`, `policies.test.ts` and `agents.test.ts` call the real API on a private database. `cases.test.ts` asks the real policy function every decision case it can express: 565 of the 2,304. It also asks the approval check 96 of the 186 cases for a recorded change; the other 90 are mostly about agents. Another 82 cases, about the steps an agent takes, are asked of the agent rules. The rest concern sessions, organizations and similar facts that are settled earlier; the API tests cover their main groups, not each case.

## Known gaps

- Two tasks in the product ask for approvals, `agents.triage` and `agents.triage_by_rules`, both for the same change: recording a queue. The tests also use one of their own, in `tests/approval-module.ts`.
- An agent's test results are what a person reported. For the agents of the four seeded companies they are typed in by the seed and say so: no test was run.
- Registering an agent does not make it run. Only four kinds of agent have a task behind them (see the Agents README).
- Started without sign-in, for local work, some buttons on the dashboards act as another synthetic person of the company and then come back, for example as the reviewer who approves what the admin asked for. The server checks each request as that person, but one human at the screen plays both. With sign-in on, those buttons cannot do this.
- A mistaken agent version cannot be withdrawn on its own: suspending the whole agent withdraws its candidates. Agents cannot be deleted.
- A policy may give activation to a role nobody holds. The tests check roles, not people.
- A draft cannot be withdrawn. It stays listed until another policy becomes active, then counts as outdated.
- No limit on repeated sign-in or invitation attempts.
- An address with an account in one organization cannot be invited by another.
- An admin can invite an invented person and open the link themselves. The inviter is on record, but nobody else confirms the person.
- No audit of the screens with a screen reader.
- If the only admin stops the platform and there is no reviewer, nobody can resume it without database access.
