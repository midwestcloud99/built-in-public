# ADR 0008: Agents run on the platform's own durable runs

Status: accepted. Contract 1.10.0. Migration 020.

**Problem.** Agent work needs a runner: a separate one written for agents, or LangGraph.js, or the worker that is already here. The platform already has saved runs, outside calls, a model gateway and approvals.

**Decision.** Use the worker that is already here, and neither of the other two. An agent is an ordinary task: a `next()` function that the worker asks again after every step, restart and approval. No dependency is added.

| Needed for this use case | What already does it |
|---|---|
| Continue after a crash without repeating a request | Saved steps with a claim number and a fixed key (ADR 0004) |
| Wait for a person, without a worker | `waiting` runs (ADR 0007) |
| A stop, a suspended person or a changed policy ends the work | Checked by the worker before every step, under the organization's lock |
| Record once | The change, its receipt and the use of its approval in one transaction |
| Limits on models | The gateway (ADR 0005) |

**Why not LangGraph.js.** It keeps its own record of where a run is. That would be a second truth beside `run`, `outside_call` and `approval`, and a stop or a policy change would have to be enforced in both. Its main strength is flow that branches, loops and is chosen by the model, and this work has six fixed steps. This is a judgment from its documented design: it was not installed, and nothing about it was measured.

**Why not a separate runner.** What one would add (claim numbers, permanent errors) is already in the worker, and a second runner would need the identity and approval checks built again.

**What this is, plainly.** A bounded workflow with one model decision. The code picks every tool and the order. The model picks one of three answers. That is less than many people mean by "agent", and it is on purpose: nothing a model writes can choose a tool, a record or a permission. This describes case triage, the only agent when this was decided. The three tasks added since (`agents.answer`, `agents.match`, `agents.brief`) run the same way, and their model returns text, not one of three answers.

**One addition to the worker.** `next()` may return `{ stop, action, recordId }`. The run is cancelled with that reason, the refusal is recorded, and what the task saved stays. A thrown error undoes the step, and with it the record of why.

**Look at it again** when an agent must choose its own steps, when several agents work together, or when a flow needs to branch more than a reader can follow in `next()`.

Limits:

- `next()` starts from the top each time, so it must read what it decided before instead of deciding again. A review has to check that.
- Rules for agents (active, tier, grants, label) are checked by the task's code through `decide()`. The worker does not know which tasks are agents. For a change it does check the agent version itself.
