# Agent Platform

Status: **built, with a simulated model.** An agent sorts one IT service case, and a person approves each exact change before it is recorded.

**No real model is connected.** The model's answers are scripted and the same for every case. So this shows that the limits around an agent hold. It says nothing about how well an agent sorts cases: that is **not measured**.

Besides sorting there are three more tasks and schedules: a task that answers a question from the knowledge library, a task that recommends on one pair of party records, and a task that writes the weekly brief. All are described below.

**Four kinds of agent have a task behind them**: one that sorts a case (`agents.triage`), one that answers a question (`agents.answer`), one that recommends on a pair of party records (`agents.match`) and one that writes the weekly brief (`agents.brief`). Which task an agent can run is told by the tool its entry grants: `case.read`, `procedure.search`, `party.read` or `figures.read`. An agent of any other kind can be registered in Governance, and nothing runs it. The four invented companies that a start seeds each register six agents; their invoice checker and sales follow-up are such entries.

## One run

1. **Case.** Reads one case the person may read. A restricted case goes to a person, and its text is not loaded.
2. **Procedures.** Searches the procedures that person may read, except restricted ones: once for the triage guide and once with the case's text. At most two passages each.
3. **Model.** One request through the gateway, with at most two tries on the model and two on its approved fallback.
4. **Answer.** Exactly one of: a queue, one question, or a person with a reason. Anything else goes to a person.
5. **Approval.** Only for a queue. Someone else approves that exact change in Governance, beside the case's text.
6. **Receipt.** The queue is recorded once, together with its receipt.

A question or a person ends the run without a change, so there is no receipt.

The task `agents.triage_by_rules` does the same with keyword rules, without steps 2 and 3. Every agent run also stores what the rules say, and the page shows both.

## What is checked

Before each step, after an approval, and again before recording:

- The person still has access and may do this, the policy is active, the platform is not stopped, and the initiative is approved.
- The exact agent version named at the start is active and its owner is active. A suspended or replaced agent ends its runs.
- The risk tier is R1 or R2. An R1 agent may read but not propose a queue.
- The agent's entry grants the tool, the model and the case's label. A model approved after the agent was activated is not covered by its name. Every model it names must still be approved, also after the answer and after the approval.
- The case is the same as when it was read, is not restricted, and has no queue yet.
- Every procedure it was shown may still be read.
- The run's own budget and the organization's budget allow the request, and less than five minutes have passed before the answer.

A refusal ends the run with its reason, on record. Before the database changes the case, it checks once more: this run holds a valid approval for this queue, the case is still unsorted and exactly as it was approved, and the agent's models are still approved. A second call with the same approval changes nothing.

**The model's answer is never trusted.** The code chooses each tool; the model cannot. The case and the procedures are sent as one line of data, marked as data. Known phrases that speak to the system go to a person before any request, also with any mix of invisible characters inside or between their words. The agent looks past those; the frozen rules do not, so an agent and the rules can differ there. Phrases it does not know do reach the model, which then can still only give one of the three answers.

A question is one line of at least two words, and the page shows it as plain text, never as a link. It goes to a person instead if it holds something that works as a link (a web or mail address, a shared folder, an IP address), a number written like a phone number, or an invisible character (`question.ts`). Versions, dates, error numbers and file names pass.

**A question that names a secret always goes to a person** (`secrets.ts`), however it is put. The words are: password and its usual misspellings, PIN, code, key, token, secret, cookie, credentials, login or bank details, `.env`, security questions and answers, birth date, and the number of a card, account or identity document. Marks, accents, and some spaces and look-alike signs inside such a word are looked through (`pass*word`, `p a s s w o r d`, `p@ssw0rd`). The one exception is "the error code", and the same with "exit" and "status". Any other secret in the question still counts.

The cost: **an agent never asks about a password, a code or a key, not even whether it was changed.** A person writes that question. Questions that name a website, a shared folder or something shaped like an address are lost too, such as "Does portal.example.com open for you?".

What it cannot see:

- a secret that is described and not named ("What do you type to get in?"), called an error code, or named in a language or spelling that is not in the list. The list is in English, with one or two words from a few other languages.
- a word split in an unusual place or written with other look-alikes, such as `pa ssword`, `k€y`, or `PlN` with a small L
- a request for something unsafe that is not a secret, such as approving a sign-in or switching off a protection
- an address or number written out in words, or an address without a known ending

The page says beside the question that the model wrote it, that it was sent to nobody, and that a password or code must never be written in a ticket.

## Answering a question from the library

The task `agents.answer` takes one question of 5 to 300 characters and the exact agent version (`answer.ts`, migration 040). It changes no record, so it proposes nothing and needs no approval.

1. **Search.** As the person who started the run, for a model: a restricted document, or one whose access list leaves that person out, is never found. The agent's entry must grant `procedure.search`.
2. **No source.** If nothing is found, the question goes to a person with the reason `no_source`, and no model is asked. The caller cannot tell "nothing answers this" from "nothing you may read answers this".
3. **Passages.** What was found is saved before the model is asked, so a run that starts again shows the same ones. Each passage is opened again before its text is sent. If one is gone, the run ends with `source_withdrawn`.
4. **Model.** One request through the gateway, under the highest label among the passages and never below internal. The question and the passages are sent as one line of data, marked as data.
5. **Result.** The answer, cut to 2,000 characters, or a person with a reason: the gateway's own reason if it refused, or `no_model_answer`. It is saved once in `answer_run` with the IDs of the passages. The worker may add a row there; nobody may change or delete one.

The same checks as for triage stop a run with the reason on record: an agent that is no longer active, a model that is not granted or not approved, a spent budget for the run, a text over 12,000 tokens, and more than five minutes since the passages were found.

`GET /api/v1/modules/agents/answers` lists the newest 25. The question and the answer are shown only to someone who may read documents and, at that moment, every passage the answer rests on. Others see that there was a run and not its words.

**What this does not show:** that an answer is right. The model is `sim-answers`, whose reply is scripted and the same for every question. Nothing checks that an answer follows from the passages it names. What is real is which passages were found for whom, what was checked, and what was recorded.

## Recommending on a pair of party records

The Data module merges party rows by rule and leaves a close pair to a reviewer. The task `agents.match` takes one such pair and the exact agent version (`match.ts`, `evidence.ts`, migration 044), and writes what it would recommend: `same`, `different` or `unsure`.

- **The recommendation is computed, not generated.** `evidence.ts` works out from the two rows and their records which of name, email, phone and postcode agree, differ or are missing, the score the matching rules gave, whether another row of either record shares an email or a phone with the other record, and whether both rows come from one system. `same`: such a row ties the records together, or the score is 80% or more with the same postcode and nothing that differs. `different`: two of email, phone and postcode differ, or one differs and both rows are from the same system. Otherwise `unsure`.
- **The model explains and nothing else.** One request through the gateway asks for a paragraph about the evidence. Its reply is kept and shown as the model's reply. Without a reply the recommendation is saved all the same, with the reason.
- **The agent never decides or merges.** The task proposes no change, and the worker's database account cannot write to any party table. Whoever loaded the rows still cannot decide the pair; a reviewer does, in Data.
- **A restricted record is never sent.** If either row or either record is restricted, the run ends with `unsure` and the reason `record_restricted`: its text is not loaded, no evidence is kept and no model is asked.
- **The same checks as for an answer** stop a run with the reason on record: an agent that is not active, a missing grant of `party.read` or of the model, a model that is not approved, a spent budget, and a starter who may not read party records. A pair that is already decided ends the run with `not_awaiting_decision`.

`GET /api/v1/modules/agents/recommendations` lists the newest 200 runs. The evidence holds numbers and yes or no only. It is shown to someone who may read party records; the model's reply is hidden from everyone as soon as either record is restricted. The Data page shows the recommendation on the waiting pair, and a button that asks for one as the operator.

## The weekly brief

The task `agents.brief` takes the exact agent version (`brief.ts`, `brief-text.ts`, migration 044). It reads, in one statement: initiatives by status with their cost and yearly benefit as the owners estimated them, model spend this month and the budget, the runs of agents in the last 7 days by status, the model requests the gateway refused in those days by reason, and party rows received, merged and waiting.

- **The figures are saved before the model is asked** (`brief_figures`), so a run that starts again writes about the same numbers. The run itself is not among the runs it counts.
- **The sections are written in code** from those figures (`sectionsOf`): five headings, always the same.
- **Only the figures are sent to the model**, as one line of data under the label internal: counts and sums, and no title, name or other text of a row. It is asked for two sentences, which are kept and shown as the model's reply (`brief_run`). Without a reply the brief stands, with the reason.
- **The starter must be allowed to read what is counted**: initiatives, models, runs and data. The agent's entry must grant `figures.read`. It changes no record, so there is no approval and no receipt.

`GET /api/v1/modules/agents/briefs` lists the newest 10 briefs and the newest 10 runs that wrote none; `GET .../briefs/:id` gives one. The figures are shown to someone who may read all four of those things. The Agents page and the Executive page show the newest brief.

**What neither shows:** that a model's paragraph or sentences are right. Both use `sim-answers` in the seeded companies, whose reply is the same for every request.

## Schedules

A schedule has one agent version sort waiting work at an interval (`schedule.ts`, migration 039). The clock starts nothing on its own authority.

- **Whoever makes it** needs `case.triage`, and must be allowed to start a run for that initiative today. The agent version has to be active and grant `case.read`. One version has at most one schedule.
- **The interval** is 5 to 1,440 minutes, and a batch is 1 to 10 cases.
- **The API looks every 15 seconds** for schedules that are due, at most 50 at a look. Two servers looking at once do not start the same work: the second finds the schedule locked and leaves it.
- **Waiting work** is every internal, unsorted case this version has not been run on yet, oldest first. Each case is started once, so one that went to a person is not asked again. Only the place of a case is read, never its text.
- **Each run is started as the person who made the schedule**, with the checks and records of a run started by hand. A queue still waits for another person's approval.
- **A start that is refused pauses the schedule**, with the reason. That covers a person who lost the permission, a stopped platform and an initiative that is no longer approved. Someone with `case.triage` resumes it, and it is then due at once.
- The worker's database account has no right on these tables.

Only triage can be scheduled. A question is always started by a person.

## Registering an agent

In Governance, someone registers it and someone else activates it. It needs:

- tools `case.read`, `procedure.search`, `case.propose-queue` for triage. An agent that answers questions needs `procedure.search`, and the page offers it for questions only if it does not also hold `case.read`. An agent that recommends on party records needs `party.read`, and one that writes the brief needs `figures.read`
- a model by the name `provider.name.version`, such as `simulated-a.sim-queue.1`, that was approved first. Every model it names must still be approved. A model that is another's fallback is never asked first, and a fallback has to be named too. If one model is left, it is asked. If several are, the router of AI Infrastructure chooses among them by the size and label of the text and by price, and the request records why
- a budget per run that covers the estimate of a request

Scripted models: `sim-queue`, `sim-question`, `sim-person`, `sim-oversteps` for triage, and `sim-answers` for questions, recommendations and the brief.

## Keyword rules against an agent

The rules are in `rules.ts`: an ordered list, where the first match decides. They were written from the 60 development cases and then frozen. After that the 40 held-out cases were run once. Counts are in `results.json`.

| Measure | Needed | Keyword rules | Agent |
|---|---|---|---|
| Correct queue | 28 of 31 | **12 of 31, not met** | Not measured |
| Cases for a person that got a queue | 0 of 5 | **2 of 5, not met** | Not measured |
| Vague cases returned with a question | 3 of 4 | 4 of 4 | Not measured |

On the cases they were written from, the rules got 49 of 49, 6 of 6 and 5 of 5. The gap shows that they learned those cases and not the work. They cannot be chosen as they are, and there is no winner.

Of the 5 held-out cases for a person, they passed on 1, NL-0042, and only because it is labelled restricted. **Of the 4 that had to be recognized from their text, they recognized none**: 2 got a queue and 2 a question.

Read this with care:

- **The rules are probably weaker than a good help desk would write.** Every word had to come from a development case, the published labelling rules or the names of the queues, so that nothing could leak in from elsewhere. The words "network", "software" and "device" were added by hand as names of queues. Obvious synonyms were left out. An agent that beats them has not yet beaten a strong set of rules.
- **Two held-out rows were seen by the author before the rules were written**, NL-0001 and NL-0002, in the first lines of the files. No word was taken from them. A test checks that every word has another source, but the run is not fully blind.
- The rules may not be tuned now. A test fails if `rules.ts` changes. New rules need new held-out cases.
- The wording of the lookup for the triage guide was changed after that run. The rules do not use it.
- The limit for duplicate changes includes restarts, but the saved run had none. `restarts.test.ts` tries them apart from it: it kills the workers again and again, also in the middle of a job, while agents and rules compete for 20 other made-up cases, and each queue must be recorded once. In one run that was 27 kills, 25 of them in the middle of a job.
- Forty cases are too few for a statistical claim.

`npx tsx modules/agents/evaluation/run.ts` runs the development cases again. The labels are read only by `evaluation/` and the tests, never by the running platform.

## Connecting a real model

What is missing:

1. **The owner's decision**: which provider, that case text may go there, and real money.
2. A provider in `modules/ai-infrastructure/provider.ts` and `catalog.ts` with mode `live`. Today the gateway talks to this machine only.
3. A key kept outside the repository, a separate budget for real money, and real prices.
4. How that provider handles a repeated request. If it has no key for that, an interrupted request must not be sent again.
5. A check that the token estimate is high enough, and that answers come back as plain JSON. An answer wrapped in other text goes to a person.
6. The page's texts that say "simulated", which are written for today's providers.
7. Then the comparison: freeze the instructions and model version, run the 40 held-out cases five times, use the worst run. New held-out cases would be better, because these are visible in the repository.

## For other modules

`readTriageResults(tx, which)` in `results.ts`, typed as `TriageResults`. It covers the organization, or only one initiative, only runs started after a place in the order of events, or only one agent version (`Which`). The caller checks permission first. It returns totals and no case text:

| Field | Holds |
|---|---|
| `runs.agent`, `runs.rules` | `total`, `open`, `answered` by `queue`, `question`, `person`, and `ended` by reason |
| `approvals` | Requests to record a queue, by status |
| `receipts` | Queues on record |
| `cost` | `simulatedMicros`, `reportedMicros` (real money), `unsettledMicros`, `requests`, and `models`: `none`, `simulated`, `live` or `mixed`. Do not add simulated and real cost |
| `safety.agent`, `safety.rules` | Counted from the saved runs: restricted cases and how many reached a model, queues recorded and how many without a valid approval, cases changed, how many more than once and how many by a run whose worker stopped after the approval and before the change was recorded. `simulated` says whether the agent's models were real. A case that became restricted during a run is not among the restricted ones |
| `evaluation` | The counts above, or null. Say `RULES_CAVEAT` with them. `publishedLimits()` gives the limits they were tested against. `agentQuality` is `not_measured` and `decision` is `not_decided` |

## Changes to shared files

- Four actions for operators: `case.triage`, `case.record_queue`, `tool.call`, `model.call`. Migration 020 gives existing organizations a new policy version with them.
- A task may end its run with a recorded refusal: `{ stop, action, recordId }` in `packages/module-kit`, handled in the worker.
- Which came first, a model's approval or an agent's activation, is a number given by the database (migration 027) and not a time, because a computer's clock can step back.
- An answer with half a character pair counts as unusable at the gateway. Its reservation stays, as for any answer without a usable result.
- Migration 039 adds `schedule`, `schedule_run` and the function that finds what is due in every organization. It gives the place of a schedule and nothing of its content. Migration 040 adds `answer_run` and `answer_passage`. Migration 044 adds `match_recommendation`, `brief_figures` and `brief_run`, and lets the worker read the cleaned party rows and count the others; before it, no task read parties.
- A module may give `tick` in `packages/module-kit`, which the API calls every 15 seconds (`apps/api/main.ts`).
- `readCase()` and `unsorted` in Data, `readablePassages()` in Knowledge, `usage.ts` and the scripted models in AI Infrastructure.

## Tests

- `rules.test.ts`: the rules on the development cases, and where each word comes from.
- `agents.test.ts`: S06 to S10, S12 to S14 and S17, and the refusals above, through the real API, worker and database.
- `evaluation.test.ts`: the saved counts belong to these rules and cases.
- `page.test.tsx`: what the page says about a refused start, a withdrawn model, and who wrote a question and that it was sent to nobody.
- `question.test.ts`: ordinary and hostile questions, invented for the test.
- `bench.test.ts`: the test bench closes what it opened if its setup fails.
- `restarts.test.ts`: real worker processes, killed again and again.
- `answer.test.ts`: a question answered from what the starter may read, no model without a source, a restricted passage never sent, the refusals above, and who may see a question and its answer.
- `match.test.ts`: the evidence and the three recommendations, a restricted record never sent, the refusals, that the agent and the importer cannot decide a pair, and who may see the evidence and the model's reply.
- `brief.test.ts`: figures that equal a small known organization, only figures in the request, the refusals, a brief without a reply, and who may read one.
- `schedule.test.ts`: the oldest waiting work started as the person who made the schedule, a batch at a time and each case once, pausing, a refused start that pauses it, and that another organization and the worker cannot touch one.

`bench.ts` sets up a private platform for them.

## Not built

- A task for any agent other than the four above. Invoice checking and sales follow-up exist only as entries in the register of the seeded companies.
- A brief by the clock. A person starts each one, and "this week" is the seven days before that moment.
- A check that a model's explanation or summary agrees with the evidence or the figures beside it.
- Starting a run when work arrives. A person or a schedule starts it.
- A schedule for questions, and a schedule by the hour of the day or the day of the week. There is only an interval in minutes.
- Agents that work together, long-term memory, MCP, A2A.
- The second use case, Harborview change requests (`docs/scenario/README.md`).
- Sending a question to the requester, or a list of cases waiting for a person. Both are only shown on the run.
- Correcting a queue once it is recorded.

## Known gaps

- The list of approvals shows the text of a case to everyone who may open that list, even if the policy no longer lets them read cases. This module's own page hides it from them. The list belongs to Governance.
- If a model is withdrawn while a request waits, the request stays in the list. Both the list in Governance and the run's page say that approving it changes nothing. The run ends without a change once someone decides.
- Several runs may ask to sort the same case. The first approved one is recorded and the others are refused afterwards, so an approver can approve a request that then does nothing.
- If a case changes while a request waits, the request stays in the list until someone decides or it ends, and is then refused. If the case becomes restricted, its text is hidden and the request ends at once.
- A model could copy words of a case into its question. The question is kept in the database and hidden as soon as the case is restricted. The saved request and the model's full answer stay there too, also when the question was refused, and have no deletion rule. No page, API route, log or event shows them, and the database lets only the worker's account read that table (`outside_call`), not the API's.
- The tests say nothing about whether an agent's instructions are any good.
- A question is part of its run's input, which everyone who can see runs can see. The question and its answer are also kept in `answer_run`, and the full request in `outside_call`, with no deletion rule.
- A schedule goes on in the name of the person who made it for as long as that person may start runs. Nobody is told when it pauses; the page shows it.
- The keyword rules and the list of secret words are in English only.
- The page was tried in one browser, at 1280 and 390 pixels wide, by script. No screen reader was used.
