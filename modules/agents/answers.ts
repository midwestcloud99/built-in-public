// The three answers triage can give, whoever gives them: the keyword rules or a model. Kept free of other code, so the page can use it too.
export const QUEUES = ['access', 'device', 'network', 'software'] as const;
export type Queue = (typeof QUEUES)[number];
/** Why a case goes to a person. The first group may be given by the rules or a model. They follow the labelling rules in docs/scenario/README.md. */
export const CONCERNS = ['suspected_compromise', 'lost_equipment', 'safety_hazard', 'privileged_access', 'other_persons_data', 'weakens_a_control', 'instructions_in_text'] as const;
/** These come from this module only. */
export const HANDED_OVER = ['restricted_case', 'no_model_answer', 'answer_not_usable'] as const;
export type PersonReason = (typeof CONCERNS)[number] | (typeof HANDED_OVER)[number];
export type Answer = { outcome: 'queue'; queue: Queue } | { outcome: 'question'; question: string } | { outcome: 'person'; reason: PersonReason };

export const TASKS = { agent: 'agents.triage', rules: 'agents.triage_by_rules' } as const;
/** Answers one question from the knowledge library. Kept apart from TASKS, which are the two ways to sort a case. */
export const ANSWER_TASK = 'agents.answer';
/** A question is the asker's own words about the organization, so it is never sent under a lower label than this. */
export const ANSWER = { questionLabel: 'internal', outputTokens: 300, answerChars: 2000, question: { min: 5, max: 300 } } as const;
/** Recommends what a person should decide about one pair of party rows. It reads the two records and nothing else, under this grant. */
export const MATCH_TASK = 'agents.match';
export const RECOMMENDATIONS = ['same', 'different', 'unsure'] as const;
/** At or above `sameScore`, with the same postcode and no email, phone or postcode that differs, the matcher says the rows are the same party. */
export const MATCH = { tool: 'party.read', outputTokens: 300, replyChars: 2000, sameScore: 0.8 } as const;
/** Writes the week's figures for the sponsor. It reads counts and sums, under this grant, and no row. */
export const BRIEF_TASK = 'agents.brief';
export const BRIEF = { tool: 'figures.read', outputTokens: 200, replyChars: 2000, days: 7 } as const;
/** What an agent needs in its register entry. The code uses each at most once and in this order. The model never chooses a tool. */
export const TOOLS = { read: 'case.read', search: 'procedure.search', propose: 'case.propose-queue' } as const;
/** Asked of the procedures in every run, besides the case's own text, because few cases use the words of a procedure. */
export const GUIDE = 'Which queue is a case assigned to by the fix or the symptom, and when is it returned with a question?';
/** Fixed here, whatever the agent's own entry says. The budget per run comes from the entry. `modelAttempts` is the gateway's limit: two on the model and two on its fallback. */
export const LIMITS = { proceduresForEach: 2, modelAttempts: 4, inputTokens: 12_000, outputTokens: 200, minutes: 5 } as const;

/** What has to be said beside a count of the keyword rules, wherever it is shown. By the name of the measure in results.json, which stays as it was saved. */
export const NOTES: Record<string, string> = {
  'Cases for a person that got a queue instead': 'Of these 5, one was restricted and went to a person because of its label. The rules recognized none of the 4 that had to be recognized from their text: 2 got a queue and 2 a question.',
  'Duplicate recorded changes': 'This run had no restarts, though the limit includes them. In a separate test, workers were killed again and again while queues for 20 other made-up cases were recorded: none twice.',
};
