# ADR 0003: Changing the policy

Status: accepted. Contracts 1.2.0, 1.13.0 and 1.17.0. Migrations 006 and 025.

| Topic | Decision | Reason |
|---|---|---|
| What a policy holds | Which roles may use which action. Facts about a record, such as "not your own proposal", stay in code | A draft cannot switch off a safety check |
| Drafting | Admins. A draft starts from the active policy and never changes once saved | What was read is what gets activated |
| Testing | `policyProblems()` checks every draft when it is shown and again when it is activated | No stored result can go stale |
| Activating | Reviewers by default, never the author. The database refuses the author too | Two accounts for every rule change |
| What was seen | Activating names the active policy the person was looking at, and is refused if it changed | They approve the differences they were shown |
| Order | Activating takes the organization's lock alone, like a stop | Nothing is saved under the old policy after the new one is active |
| Outdated drafts | Refused if another policy became active since the draft was made | It would silently undo that change |
| Going back | An admin drafts from the earlier policy and a reviewer activates it | Undoing a rule is a rule change. To act alone in a hurry, use the stop switch |
| No readable policy | A reviewer alone can restore one that was active before. If it is older than an action the platform needs, a new version adds that action for its default role, and the screen says so first | A way back that needs no database access. While stopped, resume first |
| Reading | `policy.read` has fixed roles: admin, reviewer, auditor | Someone has to find the version to restore |

What a policy must pass: only known actions and roles; both approval safeguards on; auditors read decisions and change nothing; only admins invite and change roles, because either can create an admin; admins and operators never approve; at least one role drafts and one activates; actions with fixed roles are not listed.

**Who may approve.** Admins decide who holds which role, and operators do the work, so `docs/governance` lets neither approve. This holds for every action whose name says it approves: `initiative.approve`, `mapping.approve`, `model.approve`, `release.approve`, `approval.decide`, `agent.approve_risk`, `agent.activate`, `policy.activate`, `investment.approve` and `investment.decide`, and any later one ending in `.approve`, `.approve_risk`, `.activate` or `.decide`. A test lists every action by hand, so a new one fails until someone has decided which kind it is. Sponsors may have them. `permits()` refuses whatever the active policy says, and a draft that breaks the rule cannot be activated.

What migration 025 does to an active policy that breaks it: a new version without those rights becomes active, with a note, and the old one stays on record. Nobody receives the rights instead, so an action only admins could approve waits until a new policy names someone. The exception is `policy.activate`: if nobody is left to activate a policy, reviewers get it. Unused approvals end, as with any new policy. A policy the platform cannot read is left alone; when a reviewer restores an earlier one, the same rights are taken out first and the screen lists them.

Limits:

- The tests check roles, not people. A policy may give activation to a role nobody holds. An active admin always exists and can appoint someone.
- Two accounts are not proof of two people. An admin can invite an invented reviewer, open the link and activate their own draft. The invitation is on record, but nobody else confirms it. Access reviews, which are not built, would.
- If no earlier policy was ever readable, nothing can be restored without database access.
- After a rollback, the active policy may name actions the older code does not know. They grant nothing and are ignored, so nobody is locked out. Versions from before this rule still refuse such a policy. A draft naming an unknown action is always refused. So a policy drafted on the older code takes those rights away: the page lists them, the person must confirm exactly that list, and the event records it. Coming forward again does not bring them back.
- If an earlier policy is used again on newer code, it does not mention the newer actions, so nobody has them. The page names them and offers a draft with the roles they had in the newest earlier policy that mentions them, less any role that may never approve. If no policy mentions one, the draft suggests nobody. Nothing is given by itself: an admin saves the draft and a reviewer activates it, as always.
- An action listed for nobody is a choice, so it gets no notice. Since 1.17.0 drafts keep such empty lists. Drafts saved before that left them out, so there a choice looks like a gap, once.
- Each platform version may add actions. A draft from an older policy starts without the ones it does not list, marks them "Not mentioned", and shows the difference.
