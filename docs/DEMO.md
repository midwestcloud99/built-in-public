# Five-minute demo

One fictional story through all seven modules. Northline IT Services has approved a trial of an agent that sorts its service cases. May it scale the agent? The platform refuses, because nobody has measured it, and shows what is missing.

## Before you start

```
npm ci                          # the first time only
PLATFORM_SIGNIN=1 npm run demo  # with the sign-in page, which the script uses
```

- The script signs in as each person, so it needs the sign-in page. Plain `npm run demo` has none: the portal then opens as a person of one of the four invented companies, which are not part of this story.
- The first start tells the whole story through the real API and worker, as the people whose jobs they are. It usually takes less than a minute. Later starts take seconds.
- The same start gives the four invented companies their own records, as `npm start` does. The story does not use them, and that work can still be going on when the address is printed.
- The terminal then prints the address and one password for everyone. Do not show the terminal while you share your screen.
- The password is also in `.demo`, in the files `env.json` and `platform.log`. Do not send either to anyone, not even to report a problem.
- The demo keeps its data and its pages in `.demo` and uses ports 4320 and 54339, so it touches nothing of `npm start`, and both can run at once. If something else has a port, the demo says so and changes nothing.
- Ctrl+C stops it. It also stops by itself if its terminal closes or its command is killed. `npm run demo -- --again` deletes the demo's data and starts from the beginning.
- Nothing below changes the story, so you can repeat it as often as you like.
- The live platform, which is the API, the worker and the database, runs on this computer only. A read-only copy of the portal can be published as static files with `npm run deploy`; [`HOSTING.md`](HOSTING.md) says how. This script is for the live platform.
- The release step names the commit your copy is at. A copy without a git history of its own, such as a downloaded archive, has no commit to name: the step is then left out, and part 6 has no release to show. If one of its checks fails on your computer, the terminal names it and the release stays proposed.

Every numbered line below is also run in a browser by `scripts/demo/check.ts`, on a wide and a narrow screen. The seconds are counted, not timed with a person: 145 words a minute, and a few seconds for each step. Together the five-minute version is about 4 minutes 30 seconds. In each part, say the line for the people in front of you, not both.

Every module page but Knowledge opens on a dashboard. Where a line asks for a tab, such as **Triage runs**, it is at the top of that page.

## The one-minute version, for executives (46 seconds)

1. Open the address from the terminal.
2. Sign in as Jordan Blake with `reviewer@northline.example`.
3. Click **Executive Management** in the menu.
4. Click **Investment cases**.
5. Look for **Too early to scale.**, **Jordan Blake approved this case, version 1.** and **Refused: results missing**.

**Say:** "The data is invented and the model is simulated. Jordan approved a trial of an agent that sorts cases. Scaling was refused. Nobody can supply the missing results today, because no real model can be connected. This does not show that the agent works. It shows that the platform refuses to scale it until someone has measured it."

## The five-minute version

**Say first:** "The people, cases and procedures are invented. The model is simulated: its answers are scripted. It all runs on this computer."

## 1. Messy data is held back (Data, 36 seconds)

1. Open the address from the terminal.
2. Sign in as Casey Lin with `operator@northline.example`.
3. Click **Data Platform** in the menu.
4. Click **File imports**.
5. Look under **Held files** for **short_description** and **Nothing is loaded until a mapping is approved**.
6. Look under **Reconciliation** for **Balanced**, **Quarantined: Conflicts with an earlier row** and **Quarantined: Belongs to another organization**.

**Say, to executives:** "110 rows came in. 100 were accepted, 4 were repeats, and 6 were set aside, each with a reason. The next file had different columns, so it waits."

**Say, to technical people:** "Every row has one outcome and points back to its file. The held file loads only after one person proposes a mapping and another approves it."

**Proves:** the platform set aside these six rows and held this changed file, and the totals add up. **Does not prove:** that it copes with your exports, or finds every fault. These files were made for the story.

## 2. The same question, two answers (Knowledge, 52 seconds)

1. Click **Knowledge Platform** in the menu.
2. Type `Should an affected laptop be switched off or disconnected?` in **Question**.
3. Click **Send**.
4. Look for **No permitted source answers this.**
5. Click **Sign out**.
6. Sign in as Jordan Blake with `reviewer@northline.example`.
7. Click **Knowledge Platform** in the menu.
8. Type `Should an affected laptop be switched off or disconnected?` in **Question**.
9. Click **Send**.
10. Look for **disconnected but not switched off** and **NL-KB-08**.

**Say, to executives:** "Casey's role may not read this procedure, so Casey gets no answer. Jordan's role may, and gets the exact sentence and its source."

**Say, to technical people:** "Each document lists the roles that may read it, and the search looks only at those. It matches words. No model writes the answer."

**Proves:** the same question gives each role only what it may read. **Does not prove:** that the search is good enough. The fair test is the 13 answerable questions it was not tuned on: the right passage came first for 5. On the 27 used for tuning it was 20. The question above was chosen because it works.

## 3. A model does not answer, and the fallback does (AI Infrastructure, 24 seconds)

1. Click **AI Infrastructure** in the menu.
2. Look for **No key is connected.**, **60 requests a minute · set by Morgan Reyes** and **Requests are refused at $5.00**.
3. Look under **Recent requests** for **simulated-a sim-stalls 1**, **Unknown**, **simulated-b sim-answers 1 · fallback** and **Data too sensitive for this model**.

**Say, to executives:** "This simulated model did not answer twice, so its approved fallback did. Another request held restricted data and was refused before it was sent."

**Say, to technical people:** "An attempt without an answer may still have been charged, so its full estimate counts against the budget. Label, rate and budget are checked before sending."

**Proves:** in these requests, the time limit, the fallback, the data label and the bookkeeping worked. **Does not prove:** anything about a real model. The provider is a small program on this computer, and its answers, token counts and costs are invented.

## 4. The agent asks, a person decides (Agents, 40 seconds)

1. Click **Agent Platform** in the menu.
2. Click **Triage runs**.
3. Click **NL-0012**.
4. Look for **Approved by Jordan Blake** and **was recorded once**.
5. Click **NL-0010**.
6. Look for **Its text is not shown here and never reaches a model** and **Nothing was sent to a model**.
7. Look under **Keyword rules against an agent** for **12 of 31**, **2 of 5** and **Not measured: no real model**.

**Say, to executives:** "The agent proposed a queue, a person approved it, and it was recorded once. The restricted case went to a person. Simple keyword rules were tested too, and missed two of six limits."

**Say, to technical people:** "The run holds no worker while it waits. The approval is tied to the exact change and used once, in the same transaction as the record."

**Proves:** in these runs, the limits around the agent held. **Does not prove:** that the agent is any good. Its model gives the same scripted answer for every case.

## 5. Nobody approves their own work (Governance, 39 seconds)

1. Click **Administration & Governance** in the menu.
2. Click **Controls**.
3. Click **Agents**.
4. Look for **security-triage**, **Activated by Taylor Quinn** and **Reported by Casey Lin**.
5. Click **Overview**.
6. Click **All decisions**.
7. Tick **Refusals only, including what waits for another person**.
8. Look for **Approve initiative**, **Needs a different person**, **Waiting for a risk approval** and **Platform was stopped**.

**Say, to executives:** "Morgan could not approve Morgan's own idea. The riskier agent needed two people. Both agents were switched on with test results typed in for this demo. No test was run."

**Say, to technical people:** "The server decides, and the default is no. These refusals are on record. Both agents were switched on with test results typed in for this demo. No test was run."

**Proves:** the server refused these requests, whatever the buttons show. **Does not prove:** that either agent was tested, or that this meets a particular standard. Nobody has audited it.

## 6. What would a new version break? (Engineering, 26 seconds)

1. Click **Engineering & DevOps** in the menu.
2. Click **Release checks**.
3. Look under **Would a new version break callers?** for **Breaks callers** and **Callers may not know**.
4. Look for **Approved by Jordan Blake**, **so there was nothing to compare it with** and **This platform deploys nothing**.

**Say, to executives:** "This compares today's interface with an older one and shows which parts would break a program built for the old one. The approved release had no earlier release to compare with."

**Say, to technical people:** "New values in an answer count as breaking, because an old caller does not know them. The approved release had no earlier release to compare with."

**Proves:** the differences between these two contracts are listed by route and value, and what cannot be checked is named. **Does not prove:** who calls those routes, or that this release breaks nobody. Its checks ran on this computer while the demo was prepared, and the tests were only those of the access rules.

## 7. So, may we scale it? (Executive, 35 seconds)

1. Click **Executive Management** in the menu.
2. Click **Investment cases**.
3. Look for **Too early to scale.**, **Jordan Blake approved this case, version 1.** and **The alternative, keyword rules, was tested and failed.**
4. Look under **Forecast, net hours a month** for **at 100 cases**.
5. Look for **Not measured yet**, **Hours are not savings.** and **Simulated, so it does not count.**
6. Look under **Scale, redesign or stop?** for **Refused: results missing** and **Possible now**.

**Say, to executives:** "The case for a trial was approved. Scaling was asked for and refused. At today's 100 cases, the forecast is that the agent costs more hours than it frees."

**Say, to technical people:** "The case for a trial was approved. Scaling was asked for and refused. A simulated result can never help, but a safety limit it breaks counts against it."

**Proves:** without the results, the platform refuses to scale or to redesign, and stopping stays possible. **Does not prove:** any benefit. A real model cannot be connected yet, and timed hours cannot be entered yet, so nobody can supply those results today.

## Finish with

**Say:** "This does not show that the agent works. It shows that the platform refuses to scale it until someone has measured it."

## Questions you may get

| Question | Answer |
|---|---|
| Is this in use anywhere? | No. All of its data is invented, and it runs on this computer. |
| What was approved? | The idea, and a case for a trial of the agent. Scaling was asked for and refused. |
| Which model does it use? | None. A small program on this computer plays the provider. A real one cannot be connected yet. |
| How would the missing results get in? | Today they cannot. Connecting a real model and entering timed hours are not built. |
| How much would it save? | Nobody knows. The page shows a forecast from assumptions, and $0 in cash. |
| Were the keyword rules really tested? | Yes, once, on 40 invented cases with known answers. That is too few for a statistical claim. |
| Did you set this up by hand? | No. `scripts/demo/story.ts` tells it through the API. Nothing is written into the database directly, apart from what every new database starts with: the two organizations, their people, their rules and 19 simple cases. A start also writes the four invented companies, their people and their rules, and then fills them through the API. The story uses none of that. |
