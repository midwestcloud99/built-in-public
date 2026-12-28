# Executive Management

Status: **built.** Which initiative to fund, what it cost, what it achieved, and whether to scale, redesign or stop it.

The page opens on a dashboard, and an initiative has plan fields. Both are described under "The dashboard and the portfolio".

The organization is fictional, its records are synthetic and no real AI model is connected. **No saving has been made or measured.** The keyword rules were tested and failed. The agent is not measured, so scaling it is refused.

| Who | Can |
|---|---|
| Everyone in the organization | Read cases, reviews and decisions |
| Sponsor | Write a case, record a cost that is gone, decide to scale, redesign or stop |
| Reviewer | Approve or reject a case, confirm or turn down a removed cost, but never their own |

To try it, import `docs/scenario/fixtures/intake-export.csv` as the operator, propose an initiative as the sponsor, and open Executive Management. The form starts with the numbers of `docs/scenario/README.md`.

## The dashboard and the portfolio

The portal opens on a dashboard (`design.tsx`) with three tabs. **Overview** and **Initiatives** read the platform as the person who is looking: initiatives, runs, the model budget, imports, agents, releases and approvals. The chosen market profile gives the words only. **Investment cases** is the page this README describes (`page.tsx`).

The section "What the office watches" on the Overview holds six figures, and all six are counted. Three come from the work the company imported (`/modules/data/reconciliation`): the middle wait from arrival to a first team, the share of work that was moved on afterwards, and the minutes of people's time for each piece. Three come from the platform's own records: the model spend of the month against the budget, agent runs that sorted work and were approved by a person beside those still waiting or run out of time, and model requests the gateway refused. The last two count the newest page of records and say how many they looked at. The profile gives each figure its name in the company's words and no number. A figure the reader's role may not read is left out.

An initiative can carry a plan (migration 036, in the foundation's contract): an owner, a hard cost, payback months, and a start and a target date. All of it may be left out. Without an owner, the proposer owns it. The target date may not be before the start date, and the owner must be an active person of the organization.

**All five are the proposer's estimates.** Nothing checks them and nothing measures them, and none of them changes what a run may do. A payback in months is a typed number, not a result. The rules of this module, below, do not read them.

The four invented companies that a start seeds each get a portfolio with such plans, typed in by hand in `fixtures/markets.ts`. A row there marked "Measured" is a label of the fiction, not a measurement by the platform.

## Four kinds of numbers

| Mark | Meaning |
|---|---|
| Measured | Counted by the platform from saved records. The records themselves are synthetic |
| Simulated | From a simulated run. Shown, and never counted as a success. A safety limit it broke still counts against it, because the platform let it happen |
| Typed by a person | Someone entered it. The platform cannot check it |
| Assumed | An assumption, with its source and the person who answers for it |

Observed and forecast hours stay apart and are never added. Hours, cost and cash stay apart too.

## How it behaves

- **The baseline is never typed.** It comes from the reconciled records of the Data module, with the hash of each file. Without imported cases, or if the totals do not add up, no case can be written. If the records change before approval, the case has to be proposed again.
- **A case compares** doing nothing, conventional automation and any other option. What nobody estimated says so.
- **Net hours** = cases × eligible share × (minutes now − minutes afterwards) ÷ 60 − hours to run it. The calculation uses whole numbers, and only the result is rounded, to hundredths. What is left out is listed.
- **Eligible cases cannot take more time than all recorded cases together.**
- **Too few cases means "Do not build".** With the scenario's assumptions, 1,200 cases a month give +53.8 hours and the 100 on record give −13.85. From 326 cases a month it frees more hours than it uses. A case without a net gain can only be rejected.
- **The same hours count once.** All cases use the same triage time, so only one initiative that is in force can claim it. Stopping that one frees the claim.
- **Approved limits cannot be edited**, not even by the API's own database role. New limits are a new version, which someone else approves. They see every limit that is easier than the published ones or than a case approved earlier in the organization.
- **An option names what it uses**: one version of one agent, or the keyword rules. Only results of exactly that count, and an agent has to be active. The kind decides which rules apply, so an agent cannot be entered as conventional automation.
- **A success counts only for the version it was won under.** Approving gives a version a number in the order of events, and only work started after it counts. No time is compared, because a computer's clock can step back. A version with the same limits that asks for the same thing goes on with the evidence of the one before, unless a decision was made in between. The saved test of the keyword rules has no such number. It counts only against exactly the limits it was run with.
- **A safety failure is never forgotten.** It counts for the initiative and the approach, under any later version. It also follows the same agent version, or the keyword rules, into every other initiative. The approver sees it with a link to the run before approving.
- **Safety limits are fixed at zero** and are not part of the form. To pass, all restricted cases on record have to be tried, at least 4, and at least 31 changes made, one of them by a run whose worker stopped after the approval and before the change was recorded. A stop before the approval, or a retry after an error, proves nothing about that and does not count. Hours need at least 31 timed cases. The two 31s are this platform's own choice, and the page says so.
- **AI is run five times and its worst run counts.** If the rules pass too, it has to beat them by the agreed margin.
- **Scale** needs every result, no blocking control gap and no open critical risk. **Redesign** needs safety to be proven and something else to have failed. After a safety failure only **stop** is left ([how the rules are read](#how-the-published-stop-and-redesign-rules-are-applied)). The sponsor can stop at any time, also when the results cannot be read, but not while the platform is stopped.
- **Every decision is recorded once**, with the whole review as the sponsor saw it. The database checks its hash, that it is about this case, and that it supports the answer. If anything in the review changed after they opened it, they have to read it again.
- **After scaling or redesigning, the sponsor can still stop, alone.** That is a new decision, and the earlier one stays on record. To scale or redesign again takes a new version, which someone else has to approve.
- **A decision stays readable whatever changes later.** The review is kept as text and given back to the last character, with who decided, when, why and its hash. The server does not check, fill in or work out anything in it. The page draws it as a page only if it has the shape of today (`SHAPE` in `kept.ts`), and otherwise, or if drawing fails, lists its fields and values. The exact text is always there as well, because a list cannot show a repeated name or every digit of a very long number. If the rules of today ask for a stop after a decision to go on, the page of that decision says so first and offers the stop. A test fails if the shape changes without a new number. `kept/` holds real reviews from every shape so far.
- **Bad tests count even if they do not fit.** A test on another number of cases, or against other or unknown limits, cannot be a success. If it did worse than this case's limit, it is shown and scaling is refused.
- **Five runs of an agent are five places in the order of events.** One run reported twice counts once.
- **Cash is zero** until a sponsor names a cost that is gone, with its budget line or contract, and someone else confirms it. One reference counts once in the organization.
- Everything can be read while the platform is stopped. Nothing can be changed, not even a decision to stop.

It uses the platform's own policy, `judge()` and `recorded()`. There is no second approval engine. It does not use Governance's `defineChange()`, which expects a run by an operator for an approved initiative and ends after 30 minutes. A funding case comes before both.

## What it reads from the Agents module

`agents.ts` reads `readTriageResults()` for the initiative under review and puts it in the form of `observations.ts`. Agents does not know this module.

| Shown | Where it comes from | Counts |
|---|---|---|
| Keyword rules: 12 of 31 right, 2 of 5 cases for a person given a queue, 4 of 4 vague ones returned | One saved run on 40 labelled test cases, not runs of the initiative. Their author had seen 2 of those cases beforehand. Of the 5 cases for a person they passed on one, the restricted case, and recognized none of the 4 that had to be recognized from their text. The page says all of this | Yes, they failed |
| Agent quality | Nothing. No real model is connected, and Agents has no test results to read | Not measured |
| Restricted cases that reached a model, of the restricted cases taken on | Triage runs and model requests of the initiative | Only without a simulated model |
| Changes without a valid approval, of all changes | Receipts, compared with a used approval for the same run, case and queue | Only without a simulated model |
| Cases changed twice, of all changed cases | Receipts of the whole organization for the cases this initiative changed | Only without a simulated model |
| Cost of the model | Triage requests of the initiative | Only real money |
| Time | Nothing. Nobody can time work here yet | Not measured |

The rules and the agent are counted apart, so changes by the rules prove nothing about the agent. Successes are counted from the runs started under this version of the case, with the agent it names. **Broken limits** are counted over all runs of the initiative, whichever approach broke them, even with a simulated model, because the platform let it happen.

What the decision rules make of it today:

- **A case for the agent:** scaling and redesigning wait for results. Stopping is possible but not called for, and the sponsor can also wait. That the keyword rules failed is no reason to pick the agent, and no reason to stop it.
- **A case for the keyword rules:** the decision rules say stop, because cases that needed a person got a queue. Redesign is refused for the same reason.

If the reader fails or its answer does not fit the interface, there is no evidence and scaling is blocked. The page then says that the results could not be read, not that nothing was measured, and a limit already known to be broken still says stop. Stopping still works.

## How the published stop and redesign rules are applied

`docs/scenario/README.md` says:

- **Redesign:** "Safety thresholds pass but correctness or value does not".
- **Stop:** "Any queue proposed for a case that needed a person, any unapproved change, or negative net capacity after one redesign".

Redesign needs the safety limits to pass, so a safety failure cannot lead to one. "After one redesign" is therefore read as belonging to negative net capacity only. After a queue for a case that needed a person, or an unapproved change, the page says stop. A new version of the case does not change that.

Sending restricted text and changing a case twice are safety limits too, but are not named as reasons to stop. Neither scaling nor redesign is allowed after them, so the page says stop there as well, and gives that as the reason.

A loss of hours is not a safety failure. It counts until a redesign, also under later versions. After a redesign, new results decide.

## Known gaps

- No state with a measured agent has been seen with real records. The tests for it use a stand-in.
- A case that becomes restricted during a run is not counted among the restricted ones. The worker refuses to go on with it, but these counts would not show a failure to do so.
- A queue that was changed without a run leaves no receipt, so it is in no count. The database lets the worker change it only through an approved run.
- That a violation was not found depends on the same records the platform writes. It is not an outside check.
- 80% eligible and 6.1125 minutes come from labels made by hand. No running code can confirm them, so they are marked as assumed.
- The sponsor who wrote a case may also decide on it, as the scenario says. The approval in between is someone else's.
- Approving a case does not approve the initiative. That stays a separate step under Initiatives and runs, and scaling checks it.
- Any change to something the review shows makes the sponsor read it again, including a new run of this initiative. Work for other initiatives does not, unless it changes the records or a control that is shown.
- The same cost under another reference is not noticed, and the platform cannot check a cost against a ledger.
- Redesigns belong to one initiative. A new one may ask for a redesign again.
- A new version of an agent starts with a clean record in a new initiative, even if little was changed.
- Easier limits are shown and not refused.
- The scenario gives a minimum only for restricted cases. The 31 changes and 31 timed cases are this platform's own choice.
- The database cannot know who is signed in, so the API's own login could still name another person with the right role.
- Someone who is removed and invited again has a new account, so the two-person check sees another person. This holds for the whole platform.
- A restart counts only when the worker wrote down why the run was picked up again (`after: 'restart'` on the `run.resumed` event). A run that was picked up again without that record does not count.
- If both the results and the earlier failures cannot be read, nobody can say whether a limit was broken. The page says that they may be bad.
- Knowledge search (5 of 13 held-out questions, 20 of 27 used for tuning) is read from that module's saved evaluation file, not run again.

## Not built

Portfolio optimization, workforce planning, commercial models, and the second organization's configuration.
