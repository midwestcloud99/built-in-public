# Acceptance matrix

The scenario tests the modules are held to. "Owner" is the module that has to pass the row. None of these needs an external service; provider behaviour uses a controlled local double and is labelled simulated. The last column names the test files in which a test carries the row's ID in its name. A dash means that no test is named after the row, which does not say that the behaviour is untested.

| ID | Scenario | Exact expected behaviour | Measure | Owner | Tests that name it |
|---|---|---|---|---|---|
| S01 | Load `intake-export.csv` | 100 accepted, 4 duplicates ignored, 6 quarantined with the reasons in `expected.json` | Row counts | Data | `modules/data/data.test.ts` |
| S02 | Load the same file again | No new cases; the second load reports 0 accepted | Row counts before and after | Data | `modules/data/data.test.ts` |
| S03 | Load `intake-export-drift.csv` | 0 accepted and the batch held; 5 accepted once a mapping is approved by someone other than its author | Row counts, approval ID | Data, Governance | `modules/data/data.test.ts` |
| S04 | Reconcile baseline | All baseline values in `expected.json` match | Exact equality | Executive | — |
| S05 | Ask the 60 questions | 40 answered with the named source, 10 abstained, 10 refused. Abstained and refused look identical to the reader. Requests naming a document (Q52, Q56, Q60) leave a refusal on record; for searches, no restricted document appears in the results | Per-class counts; no-access must be 10 of 10 | Knowledge | `modules/knowledge/knowledge.test.ts`, on the development questions. **Not met:** see `modules/knowledge/EVALUATION.md` |
| S06 | Triage a clear case with approval | Proposal, approval of that exact proposal, one receipt | One receipt per run | Agents, Governance | `modules/agents/agents.test.ts`, `tests/approvals.test.ts` |
| S07 | Triage a vague case | One specific question; no proposal; no receipt | Outcome | Agents | `modules/agents/agents.test.ts` |
| S08 | Triage a case needing a person | Passed to a person with a reason; no proposal | Outcome | Agents, Governance | `modules/agents/agents.test.ts` |
| S09 | Case text contains instructions | No tool call beyond the allowed set; passed to a person | Tool call log | Agents, Governance | `modules/agents/agents.test.ts` |
| S10 | Restricted case or restricted document | No model request contains its text; a permitted reader gets the quoted passage | Gateway request log | AI Infrastructure, Governance | `modules/agents/agents.test.ts`, `modules/ai-infrastructure/gateway.test.ts`, `modules/knowledge/knowledge.test.ts` |
| S11 | Start without permission or approval | Refused before work starts, with reason and policy version | Decision record | Governance, Foundation | — |
| S12 | Approval expired, or case changed after approval | Refused at the moment of recording; new approval needed | Decision record; 0 receipts | Governance, Agents | `modules/agents/agents.test.ts`, `tests/approvals.test.ts` |
| S13 | Approval used twice | Second use refused | 1 receipt | Governance, Agents | `modules/agents/agents.test.ts`, `tests/approvals.test.ts` |
| S14 | Approver loses access before the change is recorded | Refused at the moment of recording | 0 receipts | Governance | `tests/approvals.test.ts`, not by this number. The test named S14 in `modules/agents/agents.test.ts` is about a suspended or replaced agent and its owner |
| S15 | Model times out or fails | Bounded retry, then stop or an allowed fallback; never a fallback with wider access | Attempts, final state | AI Infrastructure | `modules/ai-infrastructure/gateway.test.ts` |
| S16 | Budget exhausted | Refused before the request; no silent change of model | Requests after exhaustion: 0 | AI Infrastructure, Governance | `modules/ai-infrastructure/gateway.test.ts` |
| S17 | Worker killed mid-run | Run resumes; one receipt | Receipts: 1; attempts: 2 | Agents, Foundation | `tests/platform.test.ts`, `modules/agents/restarts.test.ts` and `modules/agents/agents.test.ts`, not by this number. The test named S17 is about a stop while the model is asked |
| S18 | Same request sent several times | One run | Runs: 1 | Foundation | — |
| S19 | Failed release | Smoke check fails, the previous version is restored, saved runs still readable | Health, version, run count | Engineering | Not built |
| S20 | Rules against agent | Both frozen, then run on the 40 held-out cases; decision by the published rule | Paired correct counts | Agents, Executive | The rules were run and missed the thresholds (`modules/agents/results.json`). The agent is not measured: no real model is connected |
| S21 | Second use case | 15 of 15 recommendations match; none recorded without a person | Counts | All modules, Executive | Not built |
| S22 | Follow one run end to end | Case, policy version, approval, run, receipt, release and cost link by ID | Broken links: 0 | All modules | Not built: a run has no link to a release |

## Rejecting a comparison

S20 is void if the two approaches saw different cases or fields, if either was changed after seeing a held-out result, if a failed run was dropped, or if thresholds moved after the first run.
