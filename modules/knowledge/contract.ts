// What the knowledge routes accept and return. The portal page and later modules use the same types.
import { z } from 'zod';
import { ROLES, page, PageQuery, text, type RouteSpec } from '../../packages/contracts/index.ts';

const PATH = '/api/v1/modules/knowledge';
const id = z.uuid(), at = z.iso.datetime(), hash = z.string().regex(/^[0-9a-f]{64}$/), count = z.int().min(0), role = z.enum(ROLES);
const classification = z.enum(['internal', 'restricted']), code = z.string().regex(/^[A-Z]{2,6}-[A-Z]{2,6}-\d{2,4}$/);
/** The whole reply when nothing is quoted, whatever the cause. */
export const NO_ANSWER = 'No permitted source answers this.';

/** One quoted passage and where it comes from. `share` is how much of the question's words it covers, by weight: not a probability of being right. */
export const Passage = z.object({ id, documentId: id, code, title: z.string(), version: z.int(), number: z.int(), text: z.string(), classification, share: z.number() });
export const Answer = z.object({ answered: z.boolean(), message: z.string().nullable(), passages: z.array(Passage) });
/** What a citation opens. An older version still opens, and says which version is current. */
export const Source = Passage.omit({ share: true }).extend({ currentVersion: z.int(), source: z.string(), contentHash: hash, loadedBy: z.string(), loadedAt: at });
/** For the roles that check access. `title`, `source` and `contentHash` are null when the person asking may not read the document. */
export const Document = z.object({
  id, code, title: z.string().nullable(), classification, readers: z.array(role), version: z.int(), revision: z.int(), passages: count,
  source: z.string().nullable(), contentHash: hash.nullable(), loadedBy: z.string(), loadedAt: at, mayRead: z.boolean(),
});
export const Imported = z.object({
  code, outcome: z.enum(['loaded', 'new_version', 'unchanged', 'needs_confirmation', 'refused']), reason: z.string().nullable(), documentId: id.nullable(),
  /** What the person is looking at. To go ahead after `needs_confirmation`, send the document again with these as `replaces` and `revision`. */
  version: z.int().nullable(), revision: z.int().nullable(),
  /** Who may read the text and how it is classified: now, or once confirmed. Never wider than the file or than what was saved. */
  access: z.object({ classification, readers: z.array(role) }).nullable(),
  /** The file was stricter than the saved document, so the saved one was made stricter at once, whatever happened to the text. */
  tightened: z.boolean(),
  /** The file would allow more than `access` does. A file never widens a saved document. */
  accessDiffers: z.boolean(),
});
const Group = z.object({ asked: count, firstQuoteRight: count, laterQuoteRight: count, onlyWrongQuotes: count, noAnswer: count });
/** Counts only. The questions and expected answers are never part of it. */
const Split = z.object({
  answerable: Group, unanswerable: Group, noAccess: Group, answersGiven: count, passagesQuoted: count, passagesRight: count, passagesForbidden: count,
  citationsOpened: count, citationsMatching: count, noAnswerReplies: count, differentNoAnswerReplies: count, namedDocumentRequests: count, namedDocumentRefusalsRecorded: count,
  /** Of the questions refused for lack of access, how many a permitted reader got the passage for. For the others, words alone may explain the refusal. */
  noAccessAnsweredForPermittedReader: count, randomPickExpectedRight: z.number(),
  latencyMs: z.object({ median: z.number(), p95: z.number(), samples: count }),
});
export const Evaluation = z.object({
  ranAt: at, commit: z.string(), settings: z.object({ minimumShare: z.number(), maxPassages: z.int() }), searchHash: hash, corpusHash: hash, questionsHash: hash,
  environment: z.string(), development: Split, heldOut: Split,
});
export type PassageT = z.infer<typeof Passage>;
export type AnswerT = z.infer<typeof Answer>;
export type SourceT = z.infer<typeof Source>;
export type DocumentT = z.infer<typeof Document>;
export type ImportedT = z.infer<typeof Imported>;
export type SplitT = z.infer<typeof Split>;
export type EvaluationT = z.infer<typeof Evaluation>;

/** A question is a GET, so it is never kept as a stored reply, and asking still works while the platform is stopped. */
export const AskQuery = z.strictObject({ q: text(3, 300) });
const Readers = z.array(role).min(1).refine(r => new Set(r).size === r.length, 'Names a role twice');
export const NewDocument = z.strictObject({
  code, /** What the owning organization calls itself in its files. */ organization: text(1, 40), title: text(1, 200), classification, readers: Readers,
  passages: z.array(text(1, 2000)).min(1).max(50), /** The version and revision the person saw and wants to replace. */ replaces: z.int().min(1).optional(), revision: z.int().min(1).optional(),
});
export type NewDocumentT = z.infer<typeof NewDocument>;
export const ImportBody = z.strictObject({ source: text(1, 120), documents: z.array(NewDocument).min(1).max(50).refine(d => new Set(d.map(x => x.code)).size === d.length, 'Names a document twice') });
export const ReadersBody = z.strictObject({ readers: Readers, /** The revision the person was looking at. */ revision: z.int().min(1) });
export const RemoveBody = z.strictObject({ revision: z.int().min(1) });

export const SPECS = {
  ask: { method: 'GET', path: `${PATH}/answer`, summary: 'Ask a question; the answer is quoted from documents the caller may read', query: AskQuery, response: Answer, status: 200 },
  source: { method: 'GET', path: `${PATH}/passages/:id`, summary: 'Open a cited passage; access is checked again', response: Source, status: 200 },
  documents: { method: 'GET', path: `${PATH}/documents`, summary: 'Documents and who may read them, by code, 100 per page', query: PageQuery, response: page(Document), status: 200 },
  import: { method: 'POST', path: `${PATH}/documents`, summary: 'Load documents; a changed one needs the version and revision it replaces', idempotent: true, body: ImportBody, response: z.object({ items: z.array(Imported) }), status: 200 },
  readers: { method: 'POST', path: `${PATH}/documents/:id/readers`, summary: 'Change who may read a document, from now on', idempotent: true, body: ReadersBody, response: z.object({ id, revision: z.int() }), status: 200 },
  remove: { method: 'POST', path: `${PATH}/documents/:id/remove`, summary: 'Remove a document from search and from citations', idempotent: true, body: RemoveBody, response: z.object({ removed: z.literal(true) }), status: 200 },
  evaluation: { method: 'GET', path: `${PATH}/evaluation`, summary: 'Counts from the last evaluation; null before the first', response: z.object({ evaluation: Evaluation.nullable() }), status: 200 },
} satisfies Record<string, RouteSpec>;
