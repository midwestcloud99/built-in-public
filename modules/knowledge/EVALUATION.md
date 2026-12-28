# Evaluation of the lexical search

**S05 is not met.** Access held in every case, but too few questions were answered.

| S05 asks for | Result, all 60 |
|---|---|
| 40 answered with the named source | 25 with the right passage first, 1 more with it second |
| 10 unanswerable questions declined | 7 |
| 10 questions without access refused | 10 |
| Refused and declined look the same | 31 of 31 replies identical |
| Refusal recorded when a document is named | 3 of 3 |

## Results

| | Development | Held out |
|---|---|---|
| Answerable: right passage first | 20 of 27 | **5 of 13** |
| Answerable: right passage quoted, not first | 0 of 27 | 1 of 13 |
| Answerable: only wrong passages quoted | 0 of 27 | 0 of 13 |
| Answerable: no answer | 7 of 27 | 7 of 13 |
| Unanswerable: declined | 4 of 6 | 3 of 4 |
| No access: refused | 6 of 6 | 4 of 4 |
| Right first, of all answers given | 20 of 22 | 5 of 7 |
| Forbidden passages, of all quoted, every question counted | 0 of 28 | 0 of 9 |
| Citations that opened the exact passage | 28 of 28 | 9 of 9 |
| Expected from one random pick among readable passages | 1.9 of 27 | 0.8 of 13 |

- Right means the exact passage, such as `NL-KB-01#1`, not just the document.
- **Held-out misses:** no answer to Q02, Q04, Q10, Q18, Q23, Q26, Q30. Q37 had the right passage second, tied on word share. Q44 should have been declined and was not.
- **Development misses:** no answer to Q07, Q08, Q21, Q22, Q24, Q25, Q33. Q41 and Q47 should have been declined.
- **The held-out result is worse than development.** The settings may fit the development questions too closely. With 13 questions, chance could also explain it.
- **A refusal is only strong evidence if someone else gets the answer.** A permitted reader got the passage for 6 of the 10 no-access questions (5 of 6, and 1 of 4). For the other 4, words alone may explain the refusal. The tests that switch filters off are the better proof.

## How it was run

| | |
|---|---|
| Run | 2026-12-26 01:00:23 UTC, once: `npx tsx modules/knowledge/evaluation/run.ts --held-out` |
| Settings | Smallest word share 0.3, at most 3 passages, PostgreSQL `english` word forms, passage text only (no titles) |
| `corpus.json` SHA-256 | `5fc2fae3708676d76958ff774c123cab5254d59e462b082964a6ac7c3ba7a218` |
| `questions.csv` SHA-256 | `46cc4c1c48c79a5810d151b19810137e8add34bce046ef81c8342aff526bb2c5` |
| Search code SHA-256 (`search.ts` then `settings.ts`) | `835da76f73b00ee8030207e25c38d1915a316e990c2dcd8fb7d55cb1703dd82d` |
| Environment | Node 20.20.2 (older than the 22.19 this repository now needs), PostgreSQL 18.7, Linux (WSL2), Intel i7-8665U |

The run used the real API on a fresh database, with documents loaded through the import route. Counts are saved in `results.json`. The module's `/evaluation` route returns them and the Executive review quotes them; the Knowledge page does not show them. The query and settings have not changed since, and a test fails if they do.

**What changed after the run.** `read.ts`, which checks permission around the query, was changed to use the action name and refusal reason that the governance decision cases define. The held-out questions were not run again. The development questions give identical counts on the changed code. The hash saved by the run covered `read.ts` too (`a04866570d5db842b0c7d7baa47dd83b881f5a360145c5a5e50e4dd882005be8`); the one above was computed from the first two files as they were at the run and put in `results.json` in its place. The run was made on a commit that is not in this repository, so `results.json` names none; the three hashes say what was measured.

`read.ts` changed again later: which code-shaped words count as naming a document, and a limit of three. `search.ts`, `settings.ts` and the words passed to the search are the same. The development counts are identical; the held-out questions were not run again.

**Choosing the settings.** One trial on the 39 development questions compared six variants (PostgreSQL's own rank or weighted word share; passage text alone, with title, or with a low-weighted title) at 7 to 9 thresholds each. Weighted share on text alone gave the most right answers with no wrong one for an answerable question: 20 of 27 at both 0.25 and 0.3. The higher value also refused one more no-access question. No word list or synonym was added.

**Limits on "held out".** The held-out questions were not opened before the run. They are in this repository and the acceptance matrix mentions two of them by number, so this rests on discipline. They are now used up: any later version needs new ones.

## Time

In-process requests on one machine, with other work running. Not a load test.

| | Median | 95th percentile | Samples |
|---|---|---|---|
| Development questions | 6.1 ms | 11.6 ms | 39 |
| Held-out questions | 5.6 ms | 7.1 ms | 21 |
| Matches only a restricted document | 3.85 ms | 5.27 ms | 400 |
| Matches nothing | 3.90 ms | 5.18 ms | 400 |
| Names a forbidden document | 6.46 ms | 8.35 ms | 400 |
| Names a document that does not exist | 6.39 ms | 8.54 ms | 400 |
| 5,000 extra generated passages, ordinary question | 32 ms | 39 ms | 30 |
| The same, 50-word question | 141 ms | 160 ms | 30 |

The last six rows come from a separate script that is not in the repository.
