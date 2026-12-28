# ADR 0007: Approving one exact change, and runs that wait

Status: accepted. Contracts 1.9.0 and 1.13.0. Migrations 015 and 025. Controls AP-01 to AP-04.

**Problem.** Some work may only be done after another person agrees to that exact change. The run has to wait for them without holding a worker, and what is done must be what they saw.

**Decision.** A task's `next()` can return a proposal for one change to one record. The worker stores it, the run becomes `waiting`, and its job sleeps. A decision wakes it. The worker then asks `next()` again, checks everything, and makes the change, saves its receipt and uses up the approval in one transaction.

| Topic | Rule |
|---|---|
| What is approved | One requester, action, record and organization, with the change's name, the exact payload, the text shown, the record's revision, the agent version (or none) and the policy version. No process can edit a stored request |
| Who decides | Someone the policy allows (`approval.decide`, reviewers by default) who neither asked, nor wrote the agent version, nor owns the agent. The database refuses them as well. Admins and operators can never decide, whatever the policy says |
| What they name | The hash of the change's name and the payload they read. A reason is needed to approve and to reject |
| How long | One end time, 30 minutes after it was asked. Deciding and using must both happen before it |
| Once | Used by one conditional update, after the change is made and in its transaction. A change slower than its approval is undone |
| Changed since | A different change, payload, text, record revision, agent version or policy version refuses with `approval_mismatch` |
| Ends for good | A stop, a new active policy, a suspended or replaced agent version, or a new role or suspension of the requester, the approver or the agent's owner voids unused approvals inside that change. Undoing it does not bring them back |
| Approver | Their role is read again when the approval is used |
| After it ends | The run is cancelled with the reason and a decision record. Asking again takes a new run |
| Restricted | When a record becomes restricted, the change that does so removes its text from every approval and voids the unused ones. A quote from a restricted record is never saved |
| One per run | An approved change is the last thing a run does. Once it was asked for, the run cannot finish successfully any other way |
| Agent | A proposal naming an agent version is refused unless that version is active and its agent has an owner |

**Waiting.** `waiting` is a run status that is not final. The job's next time is the approval's end, so expiry needs no timer. Waiting uses up no attempts. A decision, expiry, stop and use of the same approval happen one after another, because each takes the organization's lock and then the run's before anything else. So does recording that a run failed.

**Text and revision.** A task reads the record in `next()`, and the platform locks it only afterwards, in `revision()`, because only `next()` says which record it is. An edit in between gives the approver old text beside a new revision. The text is therefore compared when the approval is used: `next()` is asked again and must give the same. Taking the revision before `next()` would need every task to name its record in advance, and would miss text that is not part of the revision. The price is that the approver may read outdated text and learn only afterwards that the approval was refused. A task avoids that by locking the record before it reads it.

**Who sees it.** People see their own requests. Those who decide, or may read decisions, see all. The list shows at most 5 per requester, everyone's first before anyone's second, and says how many more there are. The payload and original text are stored only in `approval`: never in events, decisions or logs. Admins may read them.

**Clock.** The database's clock is used throughout, and read once for each decision or use. If it steps back, a decision is never dated before its request, and "now" never before the decision.

Limits:

- **The task's code is trusted.** The platform cannot check that `apply()` does only what the payload says, or that `revision()` locks the record. Review must.
- The approver learns of a changed record only when the change is refused.
- A misleading proposal can still persuade. The original text is shown beside it, if the task supplies it, and characters that show nothing are spelled out. Letters that look alike are not marked.
- 30 minutes from asking is strict: a request made overnight ends before morning.
- A policy can give `approval.decide` to reviewers and sponsors only. Nobody can decide their own request in any role.
- Hiding follows the approval's own record, for service cases and knowledge documents. Text quoted from a different record is not found, so a task must not do that. Another table with restricted records needs the same trigger, `hide_approvals()`, and a line in `record_restricted()`.
- The card names each model of the agent that is withdrawn or not approved for it, and says that approving changes nothing. The task that makes the change must check this itself, as `agents.triage` does. The platform does not check it for other tasks.
- The payload stays when a record becomes restricted, as the record of what was asked. It may hold no restricted text.
- The approver's own reason stays too, because it explains the decision. It may quote the record, and the platform cannot tell. The form asks people not to.
- If a record is restricted in the very moment a worker puts its run back to sleep, the run shows as waiting until the 30 minutes end. Its approval is void at once.
- A stop voids approvals at once, but a waiting run shows as waiting until a worker cancels it.
- Payload and original text are limited to 8,000 characters each and have no deletion rule.
