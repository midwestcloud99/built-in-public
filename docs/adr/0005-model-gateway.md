# ADR 0005: One gateway for model calls

Status: accepted. Migrations 011, 017 and 024. The code is in [`modules/ai-infrastructure`](../../modules/ai-infrastructure/README.md).

**Problem.** Agents call models. Each call can leak data, spend money or fail halfway. Every call needs the same checks and the same record, whichever task makes it.

**Decision.** Build a small adapter inside the worker, not a separate gateway service. A task calls `askModel()` from its `next()` and returns the call it gets back, so [ADR 0004](0004-outside-calls.md) covers sending, crashes and stops.

## Order of checks

1. Permission and the stop switch. The worker checks both before every step.
2. The model is approved.
3. The data label is known, allowed for this model, and not restricted.
4. The text fits the model.
5. The text holds no honey token, secret or planted instruction. This check was added later, with migration 037.
6. The rate, then the budget. The database decides these one at a time for each organization.
7. The provider is not paused after repeated failures.

Only then is the call saved and sent. `docs/governance/reference.ts` puts the data label before the approval. That changes only which reason is given when both are wrong.

## Money

The most a call could cost is reserved in the transaction that saves the call. A database trigger on `outside_call` settles it in the transaction that saves the outcome. So a run that is stopped or cancelled meanwhile still settles.

After a crash, the worker first asks the provider what happened. If the provider does not know the request, it may still be on its way, so it is recorded as unknown and stays counted. Another attempt then goes through every check again, so a model withdrawn meanwhile gets nothing.

The database enforces the pairing in both directions: no model call starts without its own open reservation, and no reservation is saved without its call.

| Outcome | What counts against the budget |
|---|---|
| Answered | What the provider said it used |
| Refused by the provider, or certainly not done | Nothing |
| Unknown, or an answer without a usable token count | The whole reservation |

The input estimate is one token for each byte plus 16. That should be the most a byte-based tokenizer can produce; it must be checked for each real model. If a provider reports more than was reserved, the full amount is recorded and the budget can go below zero.

## When a call fails

- The adapter returns a provider failure as a result instead of throwing. Under ADR 0004 a thrown refusal ends the run, which would leave no chance to use a fallback after a failure.
- After a timeout or a lost connection it closes the connection, then asks the provider what became of the request. Only the provider's own word settles it. "Not known here" proves nothing, so the outcome is then unknown.
- Only answers known to mean "not done" release the money: 429, and the refusals 400, 401, 403, 404, 405, 413, 415 and 422. Any other status can come from something in between, or while the work goes on, so it stays unknown and counted.
- Two attempts on a model, each with its own key and reservation. Then the one fallback named in the approved entry, also twice, while the original is still approved. An attempt cut short by our own worker does not use up a try; the job's five starts limit those. A retry after an unknown outcome may make the provider do the work twice; both are counted.
- A refusal, by us or by the provider, ends the request. The fallback is not tried.
- Five failures in a row pause a provider for that organization for 30 seconds. Then one attempt at a time is let through.
- A fallback never has wider access than the original (governance control MO-03): it must be in the same place as the original, or on this machine. Its own data label is checked too.

## Compared with LiteLLM

Written from general knowledge. **Nothing was installed, run, measured or looked up for this comparison.**

| | This adapter | LiteLLM proxy |
|---|---|---|
| Runs as | Code in the worker | A separate Python service, with its own database for keys and spend |
| Providers | One simulated protocol. Each real provider needs an adapter | Many, behind one API |
| Budget | Reserved in the same database as the run | Has budgets and rate limits. Whether they hold under concurrent calls is not verified |
| Our rules: two-person approval, data labels, stop switch, a record tied to the run | Built in | Would still have to be written here |
| Failure handling | Small and specific | Retries, fallbacks and cooldowns exist. Whether a fallback can be limited to a location is not verified |

The rules above are most of the work, and LiteLLM would not remove them. What it would save is provider adapters, and none is needed yet.

**Look again** when a second real provider is needed. LiteLLM could then sit behind `provider.ts`, with its own retries and fallbacks switched off, so there is one place that decides.

**Verify first:** the current version and license, and which features need a paid edition; whether budgets hold under concurrent calls; what it logs by default, prompts included; what it sends out by itself; its memory use and start time; its security history.

## Before a real provider

- A decision to allow one, a change to the "this machine only" rule in ADR 0004, and a place for its key.
- Whether it ignores repeated keys, or can say what happened to one. If neither, `repeat` must be `never`.
- Which of its answers mean the work was not done, and whether a refusal or 429 can also come from something in between after the work was done.
- Whether refused and cut-off requests are charged.
- **A separate budget for real spending. This is a condition, not a wish:** simulated amounts use the same budget today.
