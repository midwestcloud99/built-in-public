# Controls and policy documents

The "Built" column says what the code in this repository enforces. [`modules/governance/README.md`](../../modules/governance/README.md) says how the module behaves. Control IDs are our own and claim no certification. Every control and document would be reviewed yearly and after any related incident, unless a shorter period is given. The owners are responsibilities, not sign-in roles: only the five roles in [`README.md`](README.md) exist in the platform.

"Critical" controls can never be waived by an exception, and all their test cases must pass before release.

## Controls

| ID | Rule | Checked at | Owner | Critical | Built |
|---|---|---|---|---|---|
| ID-01 | Every action needs a verified, unexpired session or service identity. Agents and people cannot stand in for each other | All | Admin | Yes | Partly. People: a session is looked up on every request. An agent has no identity of its own: a run acts as the person who started it |
| ID-02 | Records of another organization are invisible; the answer is "not found" | All, plus database | Admin | Yes | Yes: every query runs in `withTenant` under row-level security, and another organization's record answers "not found" |
| ID-03 | A role may do only what the active policy lists | API | Admin | Yes | Yes: `decide()` in `packages/security/policy.ts` |
| ID-04 | An invitation is single-use, expires and works only for its addressee | API | Admin | Yes | Yes: one use, 72 hours, and only for the invited person |
| ID-05 | Removing access ends sessions and stops queued and running work before its next effect. Access is reviewed quarterly | All | Admin | Yes | Partly. Suspending ends sessions and stops queued and running work. The quarterly review is not built |
| AG-01 | Only the exact certified and active agent version may act, and it needs an active owner | Gateway, tool, worker | Agent owner | Yes | Yes, at every step of the four tasks in `modules/agents` |
| AG-02 | An agent has its own identity and grants, never more than the person it acts for, who must be active, in the same organization and permitted | Gateway, tool, worker | Agent owner | Yes | Partly. The grants are checked and the caller is the person the agent acts for. The agent has no credential of its own |
| AG-03 | The risk tier decides what is allowed; unknown and R4 are refused | API, tool | Risk reviewer | Yes | Yes: R4 and unknown are refused at registration, R1 may not propose a change, and R3 may be registered but do nothing |
| AP-01 | Nobody approves their own proposal, agent, policy, role or exception | API, worker | Risk reviewer | Yes | Yes for initiatives, mappings, models, releases, investment cases, agents, policies and single changes. Exceptions are not built |
| AP-02 | An approval covers one requester, action, record and organization, and one exact payload, record revision, agent version and policy version | Worker | Sponsor | Yes | Yes: `approvalProblem()` and the `approval` table (ADR 0007) |
| AP-03 | An approval has a start, an end and a stated reason, lasts at most 30 minutes, and works once | Worker | Sponsor | Yes | Yes |
| AP-04 | The approver must still have access when the change is recorded | Worker | Risk reviewer | Yes | Yes: the approver's role is read again when the approval is used |
| DA-01 | Classification must be known and within the grant | Retrieval, gateway, tool | Data owner | Yes | Yes: at the gateway, in every agent step and in the search |
| DA-02 | Document access lists apply to search, source lookup and titles | Retrieval | Data owner | Yes | Yes: in the Knowledge search, when a passage is opened, and for titles |
| MO-01 | Only approved models granted to this agent version | Gateway | Platform engineer | Yes | Yes: the gateway refuses a model that is not approved, and an agent step one that is not granted |
| MO-02 | Budget is reserved before the request. Reviewed monthly | Gateway | Sponsor | No | Yes: reserved in the transaction that saves the call. The monthly review is not built |
| MO-03 | A fallback never has wider access than the original | Gateway | Platform engineer | Yes | Yes: the same place as the original, or this machine, and its own data label |
| TO-01 | Tool arguments must match the tool's schema | Tool | Agent owner | Yes | No. No tool takes arguments from a model: the code of each task supplies them |
| TO-02 | Tools reach listed destinations only | Tool | Platform engineer | Yes | Partly. An outside call reaches only the origins it lists, and only this machine (ADR 0004). The tools of the agents call nothing outside |
| CT-01 | Text in cases, documents and tool results never grants permission | Tool | Risk reviewer | Yes | Yes: the code chooses every tool and record, and a model's answer is one of a fixed set. Patterns at the gateway also refuse text that gives orders |
| PO-01 | Missing, unreadable or unavailable policy refuses the action, except suspending, stopping, resuming and restoring an earlier policy | All | Risk reviewer | Yes | Yes |
| PO-02 | A policy version is validated, tested and activated by someone other than its author | API | Risk reviewer | Yes | Yes (ADR 0003) |
| OP-01 | A kill switch stops new, queued and running work before its next effect. Reading, suspending and stopping still work. Someone else must resume | All | Admin | Yes | Yes (ADR 0002) |
| OP-02 | A run records its effect at most once and never after cancellation | Worker | Platform engineer | Yes | Yes: one receipt of each kind for a run, saved with the change |
| EX-01 | An exception has an owner, reason, end date and independent approver, and is allowed only for a control that is not critical | API | Risk reviewer | Yes | No. Exceptions are not built |

Two rules are not allow-or-deny decisions and need their own runtime tests: logs and traces contain no secrets or restricted text, and audit records cannot be changed.

## Documents to publish

None of these documents is written. The table says what each would commit to, and which controls would enforce it. Each has a scope, owner, independent approver, effective date, review date and version. A clause names the control that enforces it. A clause without a control is marked as guidance.

| Document | Core commitment | Controls |
|---|---|---|
| Operating charter | Every AI use has a sponsor, an owner and a way to stop it | AG-01, AP-01, OP-01 |
| Decision rights | See the RACI below | ID-03, AP-01 |
| Acceptable use | People and agents do listed tasks only; prohibited uses are tier R4 | ID-03, AG-03, TO-01 |
| Data classification and retention | Label before use; restricted data never reaches a model on this platform | DA-01, DA-02 |
| Model and cost | Approved models and hard budgets | MO-01, MO-02, MO-03 |
| Agent development, evaluation and release | Certify exact versions; certify again after any change to model, prompt, tool, data or policy | AG-01, AG-02, AG-03 |
| Human approval | A person approves the exact change, once, for a limited time | AP-02, AP-03, AP-04 |
| Security and threats | Treat content as data; check tools and destinations | CT-01, TO-01, TO-02, ID-02 |
| Incident and rollback | Stop first, then reconcile recorded effects | OP-01, OP-02, ID-05 |
| Change and exceptions | Time-limited, justified, independently approved | EX-01, PO-02 |
| Benefits | Observed and forecast values kept apart; capacity is not cash | Guidance; reviewed by sponsor |

## RACI

R does the work, A is accountable, C is consulted, I is informed.

| Decision | Admin | Sponsor | Reviewer | Operator | Agent owner | Auditor |
|---|---|---|---|---|---|---|
| Invite, change role, suspend | A/R | I | C | I | I | I |
| Approve an initiative | I | A | R | C | C | I |
| Release an agent version | I | C | A | C | R | I |
| Activate a policy | R (author) | C | A | I | C | I |
| Decide an approval request | I | A | R | R (proposes) | I | I |
| Stop the platform | A/R | I | R | I | C | I |
| Resume the platform | R | I | A/R | I | C | I |
| Register an agent | I | R | C | R | A | I |
| Grant an exception | I | R (requests) | A | R (requests) | C | I |
