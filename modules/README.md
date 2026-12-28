# Building a module

Copy the shape of [`tests/example-module.ts`](../tests/example-module.ts). It adds three routes and three tasks, and the tests run it through the real API and worker code.

## What a module adds

- Its own folder, `modules/<name>/`, with its tests and its page.
- One line each in `modules/registry.ts` and `apps/web/src/modules.ts`.
- Its text in `apps/web/src/infra.tsx`: the Infrastructure section and architect's notes that the shell puts at the end of every module page.
- Its SQL as the next numbered file in `packages/persistence/migrations`.
- A change to `packages/contracts`, `packages/security`, the dependencies or the portal shell is shared by every module, and is written down as an ADR first.

## Rules checked at startup

- Names: `executive`, `data`, `knowledge`, `ai-infrastructure`, `agents`, `engineering`, `governance`.
- Routes start `/api/v1/modules/<name>/`, always need sign-in, and every POST is idempotent. The only path parameter is `:id`, a UUID.
- Tasks are named `<name>.<something>`.
- Every route and task declares an `action`. The server checks it before your code runs, and the worker checks a task's action again before its effect. A task that changes anything needs its own action, not `run.start`.
- A module may give `tick`, for work that begins by the clock. The API calls it every 15 seconds, one call at a time. It gets the pool and `start`, and starts a run as a named person, with the checks of a run started by hand. `modules/agents/schedule.ts` is the one that exists.

`npm run check` typechecks everything under `modules/` and runs every `*.test.*` and `*.spec.*` file it finds.

The page a module gives the portal is `page.tsx`, or a `design.tsx` that opens on a dashboard and keeps `page.tsx` as a tab. Today Knowledge gives `page.tsx`, AI Infrastructure gives a `design.tsx` on its own, and the other five give a `design.tsx` around their `page.tsx`. A dashboard reads the module's routes as the person who is looking. The architect's notes describe a design: their "Next" lists name parts that are not built, and the module's README says what is.

## Rules you must follow

- Call `authorize()` as well when permission depends on the record, for example who proposed it. A new action is a contract change.
- Give `authorize()` every fact it asks for, read from the database. Pass `null` for one you could not read; it refuses.
- To refuse for a reason of your own after the permission check, use `judge()` instead, then pass the final answer to `recorded()`. The request fails if you forget.
- Lock in this order: the organization, `app_user`, `membership`, then your own rows. The server and worker already hold the organization's lock before your code runs. Sharing it, then asking for it alone in the same transaction, can deadlock.
- Ordinary work waits at most 2 seconds for that lock. Then the API answers 503 `organization_busy` with nothing saved, and the worker puts the job back.
- A route that changes people, the active policy, an agent's release or the stop switch must declare a `membership.*`, `policy.activate`, `agent.activate`, `agent.suspend` or `platform.*` action, because the lock is chosen from it. Change them only through `invite_member()`, `set_membership()`, `activate_policy()`, `activate_agent()`, `suspend_agent()` and `set_stopped()`.
- A transaction is cut off after 20 seconds.
- Query only through the `tx` you are given. It is limited to one organization.
- A new table needs `tenant_id`, row-level security, composite foreign keys, and explicit grants to `platform_api` or `platform_worker`.
- `execute()` runs inside the transaction that saves its receipts, so it is database work only. Route handlers also run inside a transaction. Neither may use the network.
- **A task that calls out** gives `calls` and `next()` instead of `execute()`. Read [ADR 0004](../docs/adr/0004-outside-calls.md) first, and see [`tests/outside.test.ts`](../tests/outside.test.ts). Calls may reach only this machine.
- **A change that needs a person's approval** goes through `defineChange()`, below. Do not build another way.
- Throw `PermanentError` when trying again cannot help. Give it a short code such as `case_missing`; other text is not shown.
- Each receipt kind can appear once per run. Export a Zod schema for its `result`, as `CaseIntakeResult` does.

## A change someone must approve

The rules are in [ADR 0007](../docs/adr/0007-approvals.md), and a complete example is [`tests/approval-module.ts`](../tests/approval-module.ts). An agent that changes a record uses this too.

```ts
const setQueue = defineChange({
  name: 'set_queue', action: 'case.record_queue', // An action of its own; the requester must hold it.
  title: 'Move the case to a queue', // Optional. What the approver reads; without it, the name as words. Each change of a task needs its own.
  payload: z.strictObject({ reference: z.string(), queue: z.enum(QUEUES) }), // Everything it does. The approver sees all of it.
  revision: async (c, caseId) => /* SELECT … FOR UPDATE; a value that differs when the record has changed, null if it is gone */,
  apply: async (c, caseId, payload) => { /* do exactly what payload says */ return [{ kind: 'queue_set', result: payload }]; },
});
const triage: SteppedTask = { action: 'run.start', input, calls: { ask }, changes: [setQueue],
  next: async ({ input, results }) => !results.ask ? { step: 'ask', call: 'ask', request: … }
    : setQueue.propose(caseId, { reference, queue: results.ask.queue }, { source: caseText, agentVersionId }) };
```

- `propose()` is typed by the payload. The run waits, and the same `next()` is asked again after the approval. It must propose the same thing, with the same `source`, or the change is refused. It may not return receipts any more: only `apply()` finishes the run.
- You never check for the approval yourself. `apply()` runs only when it is valid, and finishes the run.
- Give `source`, the text the proposal rests on, so the approver can compare. It must be text of the record you change, and the same each time. Lock the record before you read it, so the approver never sees outdated text. A run that quotes a restricted record is refused. Put no restricted text in the payload either.
- Return `{ stop, action, recordId }` when a rule says the run may not go on. It is cancelled with that reason, the refusal is recorded, and what the task saved stays. `PermanentError` undoes the step.
- `agentVersionId` is needed whenever an agent made the proposal. Leaving it out hides the agent from the approver, and lets its author or owner approve.
- A run can be `waiting`. Use `TERMINAL` to ask whether a run has ended, not a list of your own.

## Example payloads

Start a run. `task` defaults to `case_intake`, and `input` to `{}`. The task here is the one in `tests/example-module.ts`, which the product does not register:

```http
POST /api/v1/runs
Idempotency-Key: 3f0c6a52-intake
Content-Type: application/json

{"initiativeId":"5b0e8d5c-6f0e-4a55-9a43-0d6f6f5c1a10","task":"data.count_category","input":{"category":"network"}}
```

A completed run:

```json
{"id":"0b8f1c3e-52a7-4a0e-8f0e-6d1a3c5b7e21","initiativeId":"5b0e8d5c-6f0e-4a55-9a43-0d6f6f5c1a10","initiativeTitle":"Service desk intake",
 "task":"data.count_category","input":{"category":"network"},"status":"completed","reasonCode":null,"policyVersion":1,
 "traceId":"4bf92f3577b34da6a3ce929d0e0e4736","createdBy":"Casey Lin","version":3,
 "createdAt":"2026-12-25T15:00:00.000Z","updatedAt":"2026-12-25T15:00:01.000Z",
 "receipts":[{"id":"9d2f7a10-3c44-4c8b-9a51-2f6b8e0d4c33","kind":"category_count","committedAt":"2026-12-25T15:00:01.000Z","result":{"category":"network","count":4}},{"id":"2b7d4c1e-6a3f-4e2b-9c8d-1f0a5b6c7d8e","kind":"category_check","committedAt":"2026-12-25T15:00:01.000Z","result":{"verified":true}}]}
```

One event from `GET /api/v1/runs/:id/events`:

```json
{"eventId":"c1a6e0f4-7b1d-4e59-8a30-5e2d9b7f6a12","schemaVersion":1,"type":"effect.committed","occurredAt":"2026-12-25T15:00:01.000Z",
 "tenantId":"00000000-0000-4000-8000-000000000001","initiativeId":"5b0e8d5c-6f0e-4a55-9a43-0d6f6f5c1a10","runId":"0b8f1c3e-52a7-4a0e-8f0e-6d1a3c5b7e21",
 "actorId":"00000000-0000-4000-8000-000000000014","actorType":"worker","correlationId":"6c1f0a2b-8d3e-4f57-9b68-0a1c2d3e4f50",
 "causationId":"e7b3d9c2-1f4a-4b6c-8d5e-7f8091a2b3c4","traceId":"4bf92f3577b34da6a3ce929d0e0e4736","classification":"internal","evidenceMode":"synthetic",
 "data":{"receiptId":"9d2f7a10-3c44-4c8b-9a51-2f6b8e0d4c33","kind":"category_count","policyVersion":1}}
```

A refused start, with HTTP status 403. The refusal is saved as a run you can open:

```json
{"error":{"code":"forbidden","reason":"initiative_not_approved","message":"This initiative must be approved before a run can start.",
 "correlationId":"6c1f0a2b-8d3e-4f57-9b68-0a1c2d3e4f50","runId":"a4d8e2f6-0b1c-4d3e-8f5a-6b7c8d9e0f1a"}}
```

Lists return `{"items":[…],"nextCursor":"<id>"}`, newest first, 100 at a time (25 for the triage runs of Agents). Send `?before=<nextCursor>` for the next page; `null` means there is no more. Some short lists return only their newest items and have no cursor.
