# ADR 0006: The agent register

Status: accepted. Contract 1.5.0. Migrations 009 and 013.

| Topic | Decision | Reason |
|---|---|---|
| Version | Registering freezes everything: purpose, instructions, risk tier, models, tools, data limit, budget, memory, stop conditions, and the tests it must pass. The server hashes it | What was approved is what may run |
| Owner | The person who registers it. If they leave, or move to a role that cannot register agents, the agent is paused until someone takes it over | An agent always has someone answerable |
| Evidence | Test counts and known limits, recorded against one version. The server compares them with the thresholds frozen in it. All attempts are kept; the page shows the newest 10 and how many there are | Thresholds cannot move after the result |
| Activation | Another person, naming the evidence they read and the version it replaces. Refused if either has changed, or if they recorded any of its results | Two accounts, and they approve what they saw |
| Tier R3 | Also needs a separate risk approval. It counts only for the test results it was given on. Until then the answer is `review`: not yet | A third account for sensitive work |
| Tier R4, or unknown | Refused at registration | Prohibited |
| Suspension | Admin, reviewer or operator, at any time, even while stopped or without a policy. Takes the organization's lock alone, like a stop | Nothing is saved for that agent afterwards |
| Coming back | Only a new version, with new evidence and approval. Versions waiting at that moment are withdrawn | A suspension is an incident, not a pause button |
| Reading | `agent.read` has fixed roles: everyone | Someone has to find the agent to suspend |

`review` is a third outcome beside `allow` and `deny`, in the contract and the database. It never allows anything.

Limits:

- **Only the Agents module runs agents,** in tiers R1 and R2, through its four agent tasks (`agents.triage`, `agents.answer`, `agents.match`, `agents.brief`). It checks, at every step: the active version, its owner, its grants, and the person it acts for.
- **Evidence is reported by a person.** The platform does not run these tests, and the page says so.
- Models and tools are names only. The gateway and the tools must check them.
- The list has no paging. With 94 agents of 12 long versions each, it was 6 MB and took 0.4 seconds in one local trial.
- An organization can have 100 agents. They cannot be deleted.
