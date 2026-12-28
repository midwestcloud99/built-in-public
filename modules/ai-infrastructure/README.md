# AI Infrastructure

Status: **built, with a simulated provider.** One gateway for model requests, with a model catalog, a budget, limits, failure handling and a record of every attempt. Reasons are in [ADR 0005](../../docs/adr/0005-model-gateway.md).

**No real model is connected.** The provider is `double.ts`, a small HTTP server on this machine. Its answers, token counts and costs are invented, and are labelled simulated in the catalog, the record, the API and the page.

The gateway also inspects every text on its way to a model, with honey tokens, and a router can choose the model. Both are described below.

| Who | Can |
|---|---|
| Operator | Propose a model, send a test request |
| Reviewer | Approve a model someone else proposed, withdraw a model, approve someone else's request to switch an inspection rule off or to retire a honey token |
| Admin | Withdraw a model, switch an inspection rule on, ask for one to be switched off, plant a honey token, ask for one to be retired |
| Admin, reviewer, auditor | See the inspection rules, the honey tokens with their markers, and what an inspection refused |
| Sponsor | Set the budget and the rate |
| Everyone in the organization | See models, budget and requests |

## How it behaves

- **A listed model never changes.** A new price or limit is a new proposal. Withdrawing is final for that entry.
- **The provider's code decides whether it is simulated**, not the person proposing it. Only known model names are accepted.
- **Eight models carry the names of four vendors** (`catalog.ts`), with list prices and a tier: Fast, Balanced or Deep. No key is connected for any of them. The simulated provider answers for each, and every record says simulated. The prices are the vendors' list prices as read on one day, typed into the code.
- **Location is what a simulated model stands for.** All of them run on this machine.
- **Without a budget, every request is refused.** The budget is for a calendar month in UTC.
- **Money is in whole millionths of a dollar.** Reserved, unknown, simulated and reported amounts are kept apart. All of them count.
- **A refused test request is a completed run**, because the test did what it should. Its receipt says `refused` and why, and the page says to look at the outcome. The refusal is also in Access decisions. A task can end its run as cancelled and keep what it saved (`stop` in `packages/module-kit`); the test request does not use that.

- **Five failures in a row pause a provider for 30 seconds.** Then one attempt at a time is let through until one is answered. A fallback at another provider may still be tried.
- **A fallback needs its original.** If the original model is withdrawn, its fallback is not used for it either.
- **A retry sends the same text**: the one the request started with. It must be allowed under the label it had then and the label it has now.
- **The database checks too.** A call named `model` starts only with an open reservation for the same model, the same text and at least its cost, and a reservation is saved only with its call. A task that breaks this fails after its five starts, with `attempts_exhausted`.
- **Startup refuses ways around the gateway**: this adapter under another name, a copy or imitation of it, or another call with its name or address.

## Inspection before sending

The gateway looks at every text before it may go to any model (`inspection.ts`, migrations 037, 043 and 045). A rule that finds something refuses the request. It never changes the text. The rules, in this order:

| Rule | Looks for | Refused as |
|---|---|---|
| A decoy in the text | The marker of any planted honey token that is not retired, anywhere in the text | `honey_token_touched` |
| A secret in the prompt | Keys and tokens in the forms the large providers and code hosts issue, a private key block, a signed web token | `secret_in_prompt` |
| An instruction hidden in content | Text that tells its reader to drop, show or replace its instructions | `instruction_in_content` |

- **The text is inspected last.** A model that may not be used, or a label that is too high, is said first, so restricted text never gets a different answer because of what is in it.
- **A refusal is recorded like any other**: as an attempt of the request and as an access decision. No provider sees the text. A refused decoy also counts one touch on its token.
- **A honey token is a string that means nothing and opens nothing.** The server makes the marker. Where it is planted is a note by the person: the platform puts it nowhere. Someone places the marker in a file or a document, and no task has a reason to send it.
- **A rule is on unless it was switched off.** Switching on takes effect at once. Switching off takes two people: one asks, a different person approves, and the rule inspects until then. The database checks this too.
- **Retiring a honey token takes the same two people**, because it stops the gateway looking for that marker. One asks, a different person approves, and the marker is looked for until then. The one who asked may withdraw. The database checks this too.
- The worker's database account can count a touch and nothing else. It cannot plant, change or retire a token.

**What this cannot catch.** These are patterns, so they find what is written the usual way:

- an instruction in other words, in another language, or split over sentences
- a secret in a form that is not in the list, such as a plain password
- a decoy that was changed on the way, even by one character
- anything in a model's answer. Only what is sent is inspected

## Auto: the router

A request may leave the choice of model to the router (`router.ts`). It is a rule of thumb in code, not a judgement by a model.

1. **The size of the text picks the tier**: up to 600 bytes Fast, up to 3,000 Balanced, more than that Deep.
2. **The label rules models out.** Only approved models that may read the label and have room for the text stay.
3. **Price decides**: the lowest input and output price together, in that tier. If no model of the tier is left, the next higher tier is taken.
4. **One tier up, once.** If the answer does not come (failed, declined or unknown), the request is sent once more to the cheapest model of a higher tier.

The reason is saved with the request (`model_call.route`, migration 038), for example "Fast: a short text, cheapest of 3 allowed". If no model may read the text, the request is recorded as refused with `no_model_for_label`.

- **A test request** asks for it with the model `auto`. A model without a tier, such as the `sim-` ones, is never chosen there.
- **An agent** uses it only among the models its version was granted, and only if more than one of them could be asked first. There, a model without a tier counts as Fast, and if no granted model is large enough the largest below is taken.

What it does not do: it does not read the text, judge how hard a task is, or learn from results. The thresholds were chosen by hand and nothing has measured them. Every answer comes from the simulated provider, so the tiers differ in recorded price and in nothing else.

## What is known after a failure

| What happened | Recorded as | Counts against the budget |
|---|---|---|
| The connection was refused | Failed | Nothing |
| The provider says how it ended | What it says | What it used |
| The provider was too busy (429) | Failed | Nothing |
| The provider refused (400, 401, 403, 404, 405, 413, 415, 422) | Refused by provider | Nothing |
| Any other status, such as 408, 409, 425, 499 or 503 | Unknown, unless the provider says how it ended | The whole reservation |
| No answer in time or a lost connection, and the provider does not know the request | Unknown | The whole reservation |
| The worker stopped, and the provider does not know the request | Unknown, `interrupted` | The whole reservation |

- **Guaranteed:** the connection is closed before the provider is asked. A request that may have arrived is never recorded as not done, and never releases its reservation.
- **Not guaranteed:** that a closed request does not still arrive, or that work is done only once. "Not known here" can mean "not arrived yet", so a second attempt can repeat the work. Both attempts are counted.
- **The cost of this:** a worker that stops before sending uses up the estimate for that attempt until the month ends.
- An interrupted attempt does not use up one of the two tries. The job's five starts limit how many there can be.

**Money an old fault had released stays released.** In a database used before migration 017, a request that timed out could be recorded as failed with a cost of nothing, although it may have been done. Those records are not corrected: a `failed` entry with the reason `provider_timeout` or `connection_lost` is one of them, but one recorded `not_sent` after a crash cannot be told from a request that was truly never sent. So such a month may show too little use. It affects only that month's budget, and all of it was simulated money.

## The page

The portal mounts `design.tsx`: the month's budget and what is used of it, the approved models with their prices, the router, and the recent requests, one line for each attempt. It draws no pictures. Everything on it is read from the routes of this module.

To see failures, propose `sim-stalls`, `sim-busy`, `sim-drops` or `sim-refuses`, with or without a fallback, and send a test request.

## What is stored

`outside_call.request` holds the full text sent, and `outside_call.result` the full answer. No route returns either, the API's database account may not read the table, and nothing deletes them yet. The text may be public or internal. It must never be restricted, and a request must never hold a secret.

Events, decisions, receipts, `model_call` and logs hold neither text nor answers. A test request names a fixed sample or an imported case instead of taking typed text, because everyone who can see runs can see their input.

## For the Agents task

```ts
calls: { ...modelCalls() },
next: async c => {
  const asked = await askModel(c, { name: 'classify', action: 'model.call', modelId, classification, text, granted });
  if ('next' in asked) return asked.next;      // make this call
  if (asked.result.status !== 'answered') …    // refused, declined, failed or unknown, with a reason
  … asked.result.answer
}
```

- `name` identifies the request within the run. Asking again with the same name goes on with the same request, with its first model and text.
- `classification` must be read from the database. The gateway trusts it, so a wrong label would let the text through.
- Return a refusal as a receipt. Throwing undoes its record.
- `granted` lists the models of the agent's active version. It limits the fallback too.

The gateway covers the model, data label, rate, budget and inspection rules. The Agents tasks decide `model.call` themselves, with the facts of the agent's entry, before each request (`modules/agents/triage.ts`, `answer.ts`), because an agent can be suspended during a run. Still missing: an agent as the actor. `policy_decision` and events name the person who started the run.

`firstModel()` in `usage.ts` gives the model an agent asks first among those it was granted, and the router's reason if there was a choice.

## Tests

`catalog.test.ts` covers the catalog and budget. `gateway.test.ts` runs the real API and worker against the simulated provider, reads "never sent" from the provider's own request list, and asks the governance decision cases about models, labels and budgets. The provider keeps texts only when a test asks it to. Otherwise it remembers how the latest 1,000 requests ended, in memory. **A restart forgets them all**, and it then answers as if it never received them.

`inspection.test.ts` covers a planted marker, a key and a text that gives orders, ordinary texts about them that pass, a label that is said first, a rule switched off and a retired token, who may see and change them, and the router: the tier, the price, and one tier up. The page has no automatic test. `tests/start.test.ts` starts the platform with `npm start`, `npx`, the `tsx` command and `node`, and stops it with SIGTERM, Ctrl+C and repeated signals during a call. It also stops `node` and `npm` starts at many moments from the first millisecond, starts a second time, and kills each process. It starts npm without its build step; stopping just after the real build was checked by hand.

## Not built, and known gaps

- **Before any real provider: separate budgets for simulated and real money.** Today they share one.
- A real provider, streaming, and a budget for each team or agent.
- Inspecting a model's answer, and taking a secret out of a text instead of refusing the request.
- A router that knows anything about the task. It goes by size, label and price.
- Settling an unknown outcome later. It stays counted until the month ends.
- Waiting when the rate is reached or between attempts. A request over the rate is refused, and the second attempt follows at once.
- Stopping waits for the call in progress, up to 33 seconds. `npx` can end sooner than the platform, so wait a moment before the next start.
- If the `tsx` command itself is killed with SIGKILL, the platform goes on running without it. Stop it with the command that the next start prints.
- Response-time percentiles, and comparing a model with ordinary code.
- Taking back your own proposal. A reviewer or admin must turn it down.
- Finding a case for a test request reads through the case list, and does not use Data's `readCase()`.
- No check with a screen reader.
- The pause after five failures orders attempts by the computer's clock. If the clock steps back, the pause can start or end a little late.
