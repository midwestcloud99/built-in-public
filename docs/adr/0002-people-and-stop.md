# ADR 0002: People, invitations and the stop switch

Date: 2026-12-25. Status: accepted. Contract version 1.1.0.

The first part of the Governance module. Its routes are in `modules/governance/index.ts`.

## Decisions

| Area | Choice | Why |
|---|---|---|
| Actions | Added: `membership.read`, `.invite`, `.accept`, `.change`, `.suspend`, `platform.stop`, `.resume` | Each is added with its checks. Agent, approval and policy actions were added later with their own parts, and exception actions are not built, so a policy can never grant an action that has no checks yet |
| Facts | `decide()` takes typed facts per action. Every fact is required; `null` means unknown and refuses | Forgetting a fact fails at compile time, and still refuses at run time |
| Stop switch | One row per organization, read by the API and the worker. Unknown counts as stopped | |
| Built-in roles | Listing people, suspending, stopping and resuming use fixed roles that no policy can change | They must work when the policy is missing or wrong |
| Timing | Work shares a lock for its organization until it is saved. A stop or a change to people takes that lock alone | After a stop or suspension is saved, nothing allowed before it can still be saved |
| Fairness | The lock is a PostgreSQL advisory lock, which serves waiters in order | With row locks, a stream of overlapping work kept a stop waiting until it failed |
| Busy organization | Ordinary work waits at most 2 seconds, then the API answers "try again" and the worker puts the job back without using an attempt | Others keep working |
| Limits | One organization uses at most 4 of the API's 10 connections for ordinary writes and 2 for changes to people or the switch, counted per API process. Someone without permission for a change is refused before taking the lock. When the worker finds an organization busy, it sets aside that organization's other jobs too | A flood from one organization does not hold up reads, stops or other organizations. Three or more busy organizations at once still could |
| Hung work | Every transaction ends after 20 seconds | Otherwise one stuck task could hold up a stop |
| Queued work | Cancelled when the worker reaches it during a stop. It does not restart after a resume | Someone should decide to start it again |
| Invited people | They get a user and an `invited` membership at once | Every decision about them then has an actor |
| Writes to people | Narrow database functions; no table grants | A bug in a route cannot rewrite roles freely. The database also refuses to remove the last active admin |
| Returning | A suspended person comes back only through a new invitation, with a **new identity**. The old account is retired and keeps its records | The admin sees the link. If it reopened the old account, an admin could act under a colleague's name and history |
| Role changes | End the person's sessions | |

## Upgrade

Migration 004 gives each organization a new policy version that lets admins invite people and change roles. Older versions are kept. An organization with an unreadable or missing policy is left alone.

## Compatibility

Additions only, except: approving an initiative that is already decided now returns the reason `not_awaiting_decision` instead of `already_approved` (still HTTP 409) and is recorded as a refusal; `authorize()` takes typed facts; session replies gain `platformStopped`.

## Not included

- `review` as an outcome: see [ADR 0006](0006-agent-register.md). Agents as actors are not built.
- Waiting runs and network calls: see [ADR 0007](0007-approvals.md) and [ADR 0004](0004-outside-calls.md).
- Rate limits on sign-in and invitation links. An invitation secret has 256 random bits.
- Inviting an address that belongs to another organization is refused, which tells an admin that the address is in use somewhere. Withdrawing an invitation nobody accepted frees the address again.
- An admin can still invite an invented person, open the link and act as them. Invitations and the inviter are on record, but no second person confirms them. Access reviews, which are not built, are where a second person would confirm a role.
- Refused links leave a request log line but no decision record, because an unknown, used or expired link identifies nobody.
