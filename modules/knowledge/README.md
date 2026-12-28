# Knowledge Platform

Status: **built.** People ask a question and get passages quoted from documents they may read, or "No permitted source answers this." **It misses the S05 answer target**: see [EVALUATION.md](EVALUATION.md).

The Agents module has a task that answers a question from this library through a model (`modules/agents/answer.ts`). It uses the two functions under "For other modules" and nothing else of this module. No model is involved in the search here.

| Who | Can |
|---|---|
| Everyone in the organization | Ask, open a citation, read the evaluation counts through the API |
| Admin, reviewer, auditor | See which documents exist and which roles may read them. A title is hidden from someone not on its list |
| Reviewer | Load, replace and remove documents, and change access lists, for documents they may read themselves |

To try it, sign in as a reviewer and load `docs/scenario/fixtures/corpus.json`. The seed does not load it. Each organization keeps only its own documents from that file. The four invented companies that a start seeds get procedures of their own, loaded through the API as their reviewer (`fixtures/market-data.ts`).

The portal shows `page.tsx` as it is, without a dashboard in front. Like every module page it ends with an Infrastructure section and architect's notes (`apps/web/src/infra.tsx`). The picture there has a box for an answer phrased by a model: that is the run of an agent in the Agents module, not this module's search.

## How it behaves

- **Search is lexical.** PostgreSQL full-text search matches words and their forms, not meaning. A word counts more when fewer readable passages contain it. It is not BM25 and not semantic. No model is involved.
- **Access is part of the query.** Organization and access list are applied before anything is ranked, and even the word weights use only passages the person may read.
- **A citation is checked again when opened**, against today's access list. That covers older versions too.
- **Refused and unanswered look the same**: same status, headers and body. Only the correlation ID differs, as it does for every request.
- **Naming a document** searches only that document. If the person may not read it, the refusal is recorded, and the reply is the same as for a document that does not exist. The record says "Role not on the document's access list" when the document exists here, and "Record not in this organization" when it does not. In the list of decisions, the person who asked sees the second for both. An ordinary search never sees such a document, so it has nothing to record.
- **What counts as a name.** In capitals, anything shaped like a code. In small letters, only when the person may read a document whose code starts the same way, so "sign-in-30" is an ordinary word. Such words are left out of the search. A question that names more than three documents gets no answer and leaves one refusal.
- **A new version** replaces the old one in search. Older citations still open and name the current version. Whoever replaces a text names the version and revision they saw, after the page shows who will be able to read it. A saved version cannot be changed or added to, not even by the API's own database role.
- **A file can make access stricter, never wider.** The stricter classification counts, and only roles named by both the file and the saved document can read. This takes effect at once, for older versions too, even if the new text is not confirmed. If the file leaves out the loader's own role, that role stays on the list and the text is refused. Allowing more is done on the page, against the revision the person saw.
- **In a database made before migration 014,** a document is restricted, and only its readers who manage documents can read it, if one of its files once named a different access. A reviewer can add readers again. The classification cannot be lowered. The migration cannot see documents that were removed and then loaded again with wider access.
- **Removing does not reset access.** Loading the same code again starts from the access it had when removed, and asks first if the file would allow more.
- **Removal** takes a document out of search and stops its citations at once.
- **Questions are not stored.** Asking works while the platform is stopped; changing documents does not.

## Documents

One numbered fact is one passage, word for word. The facts were not expanded into fuller texts: the development questions were already known when the documents were written, and any added wording could have been fitted to them.

## For other modules

Use `findPassages()` and `openPassage()` in `read.ts`, from the API or the worker. Give the person's ID, not a role: role, policy and access list are read at the moment of use, and refusals are recorded. `use` is required. `'model'` never returns restricted documents; `'quote'` is for showing text to that person. A person from another organization makes the call fail.

Any other `use`, or none, makes the call fail.

A result is not a lasting permission. Call `openPassage()` again before using a passage later. A reply already being prepared when access is taken away may still contain the text.

**`'model'` does not check the stop switch.** People may read while the platform is stopped, so these functions answer then too. Agents must check the switch before sending anything to a model.

## Policy actions

Three actions. `document.read` is the one the governance decision cases describe, with the same facts and reasons, so 32 of those cases run against the real policy code. `library.read` shows the document list, and `document.manage` changes documents. A person who is not on the access list is refused with `not_found`, as those cases ask; the decision still names the document when it exists in the organization. Migration 010 gives existing organizations a new policy version with these actions, as migration 007 did for the Data actions.

## Not built

Dense search, hybrid search and reranking are not built, and nothing here imitates them. There are no embeddings and no vector index anywhere in the platform. They would need:

- an owner decision on a model, and whether it runs locally or as an outside service. Neither is available here: the platform downloads no model and calls no paid service;
- the pgvector extension, not checked for the bundled PostgreSQL, or another index;
- a rule for restricted text, which may not go to a model;
- new held-out questions, because these have been used.

## Known gaps

- Seven of 13 held-out answerable questions got no answer. Rewording the question can help; the page does not say so.
- One reviewer alone can widen access to a restricted document. The change is recorded, but nobody else confirms it.
- Classification can only be raised, by loading a file that says `restricted`. Nothing lowers it. Lowering it would need a second person's approval, and that is not built for documents.
- A stricter file takes effect without a question. A mistaken one has to be undone on the page, and its classification cannot be.
- Removed text stays in the database with no deletion rule. No route returns it.
- Access lists hold roles, not named people or groups.
- Every question reads all passages the person may read. See the timings in EVALUATION.md.
- Naming a document takes longer than a plain search, because refusals are written. Forbidden and non-existent names take the same time.
- One import can be about 16 KB.
- Checking a file's organization reads `data_source`, a table of the Data module, because that module offers no function for it.
- The page was tried in headless Chromium at 1280 and 390 px. No check with a screen reader.
