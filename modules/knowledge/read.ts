// How everything reads documents: this module's own routes, and later modules such as Agents. Do not query the tables.
// Works for the API and the worker. The person's role, the policy and the access list are read at the moment of use, never taken from the caller.
import { activePolicy, holdAccess, recordDecision, type Tx } from '../../packages/persistence/index.ts';
import { decide, permits, type Caller, type PolicyResult } from '../../packages/security/policy.ts';
import type { PassageT, SourceT } from './contract.ts';
import { SEARCH, splitCodes } from './search.ts';
import { SETTINGS } from './settings.ts';

/**
 * `personId` is who will see the text, or on whose behalf a task runs. `use` has no default on purpose:
 * 'quote' shows the text to that person. 'model' is for text that may reach a model, and never returns a restricted document.
 * It does not look at the stop switch, because people may read while the platform is stopped: whoever sends text to a model has to check that first.
 */
export type Reader = { tx: Tx; tenantId: string; personId: string; correlationId: string; use: 'quote' | 'model' };

async function callerNow({ tx, personId, use }: Reader): Promise<Caller> {
  // The type asks for it, but untyped code can still forget it. Guessing 'quote' would hand restricted text to a model.
  if (use !== 'quote' && use !== 'model') throw Error("Say what the text is for: use must be 'quote' or 'model'");
  const { role, stopped } = await holdAccess(tx, personId, 'read');
  return { actorId: personId, role, stopped };
}
/** The person who asked is told nothing. The record says which it was: no such document, or one they are not on the list of. */
const refusal = (r: Reader, resourceId: string | null, verdict: PolicyResult & { documentId?: string | null }) =>
  recordDecision(r.tx, { ...verdict, reasonCode: verdict.reasonCode === 'not_found' && verdict.documentId ? 'not_on_access_list' : verdict.reasonCode, tenantId: r.tenantId, actorId: r.personId, action: 'document.read', resourceId, correlationId: r.correlationId });

/** More than this in one question is recorded as one refusal, so a question cannot fill the decision log. */
const MAX_NAMED = 3;
/**
 * The documents a question names. In capitals, anything shaped like a code is one. In small letters, as in "sign-in-30", only when the person may read
 * a document whose code starts the same way. Neither depends on a document they may not read, so the answer cannot show that one exists.
 */
async function namedDocuments(r: Reader, role: Caller['role'], question: string, codes: string[]) {
  const plain = question.replace(/[\u2010-\u2015\u2212]/g, '-'), start = (code: string) => code.replace(/\d+$/, '');
  if (codes.every(code => plain.includes(code))) return codes;
  const { rows } = await r.tx.query('SELECT code FROM knowledge_document WHERE tenant_id = $1 AND $2 = ANY(readers) AND removed_at IS NULL', [r.tenantId, role]);
  return codes.filter(code => plain.includes(code) || rows.some(d => start(d.code) === start(code)));
}

/**
 * Passages that answer a question, best first, or none. None can mean that nothing matches or that something is not permitted, and the caller cannot tell which.
 * If the question names a document, only that document is searched. When one they may not read is named, the refusal is recorded, whether or not it exists.
 */
export async function findPassages(r: Reader, question: string): Promise<PassageT[]> {
  const who = await callerNow(r), policy = await activePolicy(r.tx), may = permits(policy, { ...who, action: 'document.read' });
  if (!may.allow) { await refusal(r, null, may); return []; }
  const { codes: shaped, words } = splitCodes(question), codes = await namedDocuments(r, who.role, question, shaped);
  let refused = codes.length > MAX_NAMED;
  if (refused) await refusal(r, null, { ...may, allow: false, reasonCode: 'too_many_documents' });
  else if (codes.length) {
    const { rows } = await r.tx.query('SELECT id, code, readers, classification FROM knowledge_document WHERE tenant_id = $1 AND code = ANY($2) AND removed_at IS NULL', [r.tenantId, codes]);
    for (const code of codes) {
      const verdict = judge(r, policy, who, rows.find(d => d.code === code));
      if (!verdict.allow) { refused = true; await refusal(r, verdict.documentId, verdict); }
    }
  }
  // The search runs even after a refusal, so that both take about as long.
  const { rows } = await r.tx.query(SEARCH, [words, r.tenantId, who.role, SETTINGS.minimumShare, SETTINGS.maxPassages, codes.length ? codes : null, r.use === 'model']);
  return refused ? [] : rows;
}

const SOURCE = `SELECT p.id, d.id AS "documentId", d.code, v.title, p.version, p.number, p.body AS text, d.classification, d.version AS "currentVersion",
      v.source, v.content_hash AS "contentHash", u.name AS "loadedBy", v.loaded_at AS "loadedAt", d.readers
    FROM knowledge_passage p JOIN knowledge_document d ON d.tenant_id = p.tenant_id AND d.id = p.document_id
    JOIN knowledge_version v ON v.tenant_id = p.tenant_id AND v.document_id = p.document_id AND v.version = p.version JOIN app_user u ON u.id = v.loaded_by`;
/** The passage behind a citation, or null. Null covers a passage that does not exist, was removed, or may not be read. The record names the document when it exists here. */
export async function openPassage(r: Reader, passageId: string): Promise<SourceT | null> {
  const who = await callerNow(r), policy = await activePolicy(r.tx);
  const { rows: [found] } = await r.tx.query(`${SOURCE} WHERE p.id = $1 AND p.tenant_id = $2 AND d.removed_at IS NULL`, [passageId, r.tenantId]);
  const verdict = judge(r, policy, who, found && { ...found, id: found.documentId });
  if (!verdict.allow) { await refusal(r, verdict.documentId ?? passageId, verdict); return null; }
  const { readers: _, ...source } = found;
  return { ...source, loadedAt: source.loadedAt.toISOString() };
}

/** For a page that shows citations saved earlier: those this person may read now, in the order given. The others are left out and not recorded, because the person did not ask for them. */
export async function readablePassages(r: Reader, passageIds: string[]): Promise<SourceT[]> {
  const who = await callerNow(r), policy = await activePolicy(r.tx);
  const { rows } = await r.tx.query(`${SOURCE} WHERE p.id = ANY($1) AND p.tenant_id = $2 AND d.removed_at IS NULL ORDER BY array_position($1, p.id)`, [passageIds, r.tenantId]);
  return rows.filter(f => judge(r, policy, who, { ...f, id: f.documentId }).allow).map(({ readers: _, ...source }) => ({ ...source, loadedAt: source.loadedAt.toISOString() }));
}

type Found = { id: string; readers: string[]; classification: string } | undefined;
function judge(r: Reader, policy: Parameters<typeof decide>[0], who: Caller, d: Found): PolicyResult & { documentId: string | null } {
  if (!d) { const role = permits(policy, { ...who, action: 'document.read' }); return { ...role, ...(role.allow ? { allow: false, reasonCode: 'not_found' } : {}), documentId: null }; }
  const verdict = decide(policy, who, 'document.read', { id: d.id, audience: d.readers, classification: d.classification });
  return { ...(verdict.allow && r.use === 'model' && d.classification !== 'internal' ? { ...verdict, allow: false, reasonCode: 'not_for_models' } : verdict), documentId: d.id };
}
