# ADR 0004: Calls outside the database

Status: accepted; cancelling by the requester is not built. Migration 008. Every model request of AI Infrastructure and Agents is made this way. Data and Knowledge call nothing outside the database.

**Problem.** A task ran inside one database transaction. A network call there would hold locks while it waits, could not be undone, and could happen twice if a slow worker lost its job to another.

**Decision.** A task that calls out is written as steps. The worker repeats three stages:

1. **Decide, in a transaction.** Check that this worker still owns the job, and that the person, policy and stop switch still allow it. Ask the task's `next()` what to do. Save the exact request and its key.
2. **Call, with no transaction open.** A stop or suspension never waits for it.
3. **Save the result, in a transaction,** only if this worker still owns the job. Then start again at 1.

A call whose outcome is unknown is settled first, before `next()` is asked anything. If a call's failure ends the run, both are saved in one transaction.

When `next()` returns receipts, they are saved with the run's completion, as before. Tasks without outside calls keep using `execute()`.

| Topic | Rule |
|---|---|
| Ownership | Every claim of a job gets a number that only goes up. Saving with an old number does nothing |
| Request | Saved before sending. A retry sends the saved request with the same key, even if `next()` now answers differently |
| Time | Each call states a limit, 60 seconds at most, counted from when it is planned. The worker stops waiting then, even if the code ignores it, and holds the job a little longer than that |
| Results | Checked against a schema, 262,144 characters at most, and text the database can keep. Otherwise the run fails with `result_invalid` and the call counts as made |
| Error text | Never logged or saved, because it can quote the other side. The log has a fixed reason and the place in our code |
| Where to | Each call lists its exact origins. Redirects are refused. **Only this machine is allowed** |
| Stopping a worker | It finishes the call it is making, saves it and starts nothing more. The next worker goes on with the run, and no attempt is used up |
| Secrets | Never in a request, because requests are saved. Read them in the call's code |

## When something goes wrong

What the call's own code says is believed. An error the platform raises, or a `PermanentError`, proves nothing once a request has left: the outcome is then unknown.

| What happened | How the code says so | Then |
|---|---|---|
| The other side said no, for good | throws `CallRefused` | The run fails at once |
| It certainly did not happen, such as a refused connection or "too busy" | throws `CallNotMade` | Try again later, 5 attempts in all |
| Nobody knows: a timeout, a lost connection, a crash | any other error | Depends on `repeat`, below |

| `repeat` | Use when | After an unknown outcome |
|---|---|---|
| `safe` | It only reads, or the other side ignores a repeated key | Send again with the same key |
| `check` | The other side can say whether a key was handled | Ask first. Only an answer of exactly `null` means it did not happen; then access is checked again before sending |
| `never` | Neither | The run fails with `outcome_unknown`, for a person to look into |

If attempts run out while an outcome is unknown, the run says `outcome_unknown`, not `attempts_exhausted`. Any task may throw `PermanentError` to fail at once.

## Limits

- Requests are kept in full with no deletion rule. No route returns them. This must be settled before real data.
- A run cancelled while a call is unknown shows the cancel reason. The unknown call is in its timeline.
- A stop cannot recall a call already sent. Its result is saved, and nothing follows it.
- "Exactly once" is not promised. A computer that sleeps between the last check and sending could send late, so the receiver should ignore repeated keys.
- The worker limits the `fetch` it hands out. Code that used another way out would escape that, so review must catch it.
- One worker makes one call at a time, so slow calls delay other jobs. Run more workers, or allow several jobs per worker, when that is measured as a problem.

## Related

- **Waiting for a person**: see [ADR 0007](0007-approvals.md).

## Not built

- **Cancel by the requester**: it would prevent the next step, and keep finished calls and receipts visible.
