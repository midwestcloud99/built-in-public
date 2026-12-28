// Knowledge Platform: documents with access lists, lexical search, quoted answers and citations. Reading is in read.ts.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import type { z } from 'zod';
import type { PageQuery } from '../../packages/contracts/index.ts';
import { ApiError, body, judge, notFound, ok, recorded, refuse, tell, type Ctx, type ModuleRoute, type PlatformModule, type Result } from '../../packages/module-kit/index.ts';
import { sha256 } from '../../packages/security/credentials.ts';
import { Evaluation, NO_ANSWER, SPECS, type AskQuery, type ImportBody, type ImportedT, type NewDocumentT, type ReadersBody, type RemoveBody } from './contract.ts';
import { findPassages, openPassage, type Reader } from './read.ts';

const PAGE = 100;
const reader = (c: Ctx): Reader => ({ tx: c.tx, tenantId: c.who.tenantId, personId: c.who.userId, correlationId: c.correlationId, use: 'quote' });
/** One change to documents at a time in an organization, so each sees everything the one before it saved. */
const takeTurn = (c: Ctx) => c.tx.query("SELECT pg_advisory_xact_lock(hashtextextended('knowledge:' || $1, 7403))", [c.who.tenantId]);
/** Of the title and passages, so any change to the text gives another hash. */
export const contentHash = (d: { title: string; passages: string[] }) => sha256(JSON.stringify([d.title, ...d.passages]));

const file = new URL('./results.json', import.meta.url);
const evaluation = existsSync(file) ? Evaluation.parse(JSON.parse(readFileSync(file, 'utf8'))) : null;

type Current = { id: string; version: number; revision: number; readers: string[]; classification: 'internal' | 'restricted'; contentHash: string };
const CURRENT = `SELECT d.id, d.version, d.revision, d.readers, d.classification, v.content_hash AS "contentHash"
  FROM knowledge_document d JOIN knowledge_version v ON v.document_id = d.id AND v.version = d.version WHERE d.removed_at IS NULL`;

type Access = { classification: 'internal' | 'restricted'; readers: string[] };
/** The stricter of two levels: restricted if either is, and only the readers both name. */
const stricter = (a: Access, b: Access): Access => ({ classification: a.classification === 'restricted' || b.classification === 'restricted' ? 'restricted' : 'internal', readers: a.readers.filter(r => b.readers.includes(r)) });
const same = (a: Access, b: Access) => a.classification === b.classification && [...a.readers].sort().join() === [...b.readers].sort().join();

const saveVersion = (c: Ctx, documentId: string, version: number, source: string, d: NewDocumentT) =>
  c.tx.query('SELECT save_knowledge_version($1,$2,$3,$4,$5,$6,$7)', [documentId, version, d.title, source, contentHash(d), c.who.userId, d.passages]);

/**
 * Loads one document. A file may make a saved document stricter, never wider: an old copy would quietly undo a restriction.
 * Being stricter takes effect at once, even when the new text still has to be confirmed or is refused. The same holds for a document that was removed.
 */
async function load(c: Ctx, source: string, organization: string, d: NewDocumentT): Promise<ImportedT> {
  const result = (outcome: ImportedT['outcome'], more: Partial<ImportedT> = {}): ImportedT => ({ code: d.code, outcome, reason: null, documentId: null, version: null, revision: null, access: null, tightened: false, accessDiffers: false, ...more });
  if (d.organization !== organization) return result('refused', { reason: 'wrong_organization' });
  const file: Access = { classification: d.classification, readers: d.readers };
  const { rows: [now] } = await c.tx.query<Current>(`${CURRENT} AND d.code = $1`, [d.code]);
  if (!now) {
    const { rows: [old] } = await c.tx.query<Access & { id: string; version: number; revision: number }>('SELECT id, version, revision, classification, readers FROM knowledge_document WHERE code = $1 ORDER BY version DESC LIMIT 1', [d.code]);
    const id = randomUUID(), access = old ? stricter(file, old) : file, verdict = await judge(c, 'document.manage', { id, readers: old?.readers ?? file.readers, next: access.readers });
    // The new text is not loaded yet, or not at all, so the removed document has to remember what this file made stricter.
    const remember = async () => {
      const may = old && await judge(c, 'document.manage', { id: old.id, readers: old.readers, next: old.readers });
      if (!old || !may?.allow) return old?.revision ?? null;
      const kept: Access = { ...access, readers: old.readers.filter(r => access.readers.includes(r) || r === c.access.role) };
      if (same(kept, old)) return old.revision;
      await recorded(c, 'document.manage', old.id, may);
      if (kept.classification !== old.classification) await c.tx.query('SELECT restrict_document($1)', [old.id]);
      await c.tx.query('UPDATE knowledge_document SET readers = $2, revision = $3 WHERE id = $1', [old.id, kept.readers, old.revision + 1]);
      await tell(c, 'knowledge.access_changed', { documentId: old.id, before: old.readers, after: kept.readers, classification: kept.classification, policyVersion: may.policyVersion });
      return old.revision + 1;
    };
    if (!verdict.allow) { await recorded(c, 'document.manage', id, verdict); await remember(); return result('refused', { reason: verdict.reasonCode }); }
    const accessDiffers = !same(access, file);
    if (accessDiffers && (d.replaces !== old!.version || d.revision !== old!.revision)) {
      await recorded(c, 'document.manage', id, { ...verdict, allow: false, reasonCode: 'document_changed' });
      return result('needs_confirmation', { version: old!.version, revision: await remember(), access: access as ImportedT['access'], accessDiffers });
    }
    await recorded(c, 'document.manage', id, verdict);
    // Numbering goes on after a removal, so two different texts never share a citation such as "NL-KB-01, version 1".
    const version = (old?.version ?? 0) + 1;
    await c.tx.query('INSERT INTO knowledge_document (id, tenant_id, code, classification, readers, version) VALUES ($1,$2,$3,$4,$5,$6)', [id, c.who.tenantId, d.code, access.classification, access.readers, version]);
    await saveVersion(c, id, version, source, d);
    await tell(c, 'knowledge.document_loaded', { documentId: id, version, readers: access.readers, policyVersion: verdict.policyVersion });
    return result('loaded', { documentId: id, version, revision: 1, access: access as ImportedT['access'], accessDiffers });
  }

  const may = await judge(c, 'document.manage', { id: now.id, readers: now.readers, next: now.readers });
  if (!may.allow) { await recorded(c, 'document.manage', now.id, may); return result('refused', { reason: may.reasonCode }); }
  // Their own role stays on the saved list, or nobody could manage it. If the file leaves it out, its text is refused below.
  const both = stricter(now, file), access: Access = { ...both, readers: now.readers.filter(r => both.readers.includes(r) || r === c.access.role) }, tightened = !same(access, now);
  let { revision } = now;
  if (tightened) {
    revision++;
    if (access.classification !== now.classification) await c.tx.query('SELECT restrict_document($1)', [now.id]);
    await c.tx.query('UPDATE knowledge_document SET readers = $2, revision = $3 WHERE id = $1', [now.id, access.readers, revision]);
    await tell(c, 'knowledge.access_changed', { documentId: now.id, before: now.readers, after: access.readers, classification: access.classification, policyVersion: may.policyVersion });
  }
  const about = { documentId: now.id, version: now.version, revision, access: access as ImportedT['access'], tightened, accessDiffers: !same(access, file) };
  const verdict = await judge(c, 'document.manage', { id: now.id, readers: access.readers, next: both.readers });
  // Tightening is a change of its own. It gets its own decision unless the one about the text already says the same.
  const decided = async (final: typeof verdict) => { if (tightened && !final.allow) await recorded(c, 'document.manage', now.id, may); await recorded(c, 'document.manage', now.id, final); };
  if (!verdict.allow) { await decided(verdict); return result('refused', { ...about, reason: verdict.reasonCode }); }
  if (now.contentHash === contentHash(d)) { await decided(verdict); return result('unchanged', about); }
  if (d.replaces !== now.version || d.revision !== now.revision) {
    await decided({ ...verdict, allow: false, reasonCode: 'document_changed' });
    return result('needs_confirmation', about);
  }
  await decided(verdict);
  await saveVersion(c, now.id, now.version + 1, source, d);
  await c.tx.query('UPDATE knowledge_document SET version = $2, revision = $3 WHERE id = $1', [now.id, now.version + 1, revision + 1]);
  await tell(c, 'knowledge.document_loaded', { documentId: now.id, version: now.version + 1, readers: access.readers, policyVersion: verdict.policyVersion });
  return result('new_version', { ...about, version: now.version + 1, revision: revision + 1 });
}

/** Checks a change to one document, and that it is still as the person saw it. */
async function change(c: Ctx, revision: number, next: string[] | null, save: (d: Current, policyVersion: number | null) => Promise<Result>): Promise<Result> {
  await takeTurn(c);
  const { rows: [d] } = await c.tx.query<Current>(`${CURRENT} AND d.id = $1`, [c.id]);
  if (!d) return notFound(c, 'document.manage', c.id);
  const verdict = await judge(c, 'document.manage', { id: d.id, readers: d.readers, next: next ?? d.readers }), stale = verdict.allow && d.revision !== revision;
  await recorded(c, 'document.manage', d.id, stale ? { ...verdict, allow: false, reasonCode: 'document_changed' } : verdict);
  const refused = (status: number, code: string, reason: string, message: string) => { const r = refuse(c, status, code, reason); (r.body as { error: { message: string } }).error.message = message; return r; };
  if (stale) return refused(409, 'conflict', 'document_changed', 'This document changed while you were looking. Check it and try again.');
  if (verdict.reasonCode === 'not_on_access_list') return refuse(c, 404, 'not_found', 'not_found');
  if (verdict.reasonCode === 'would_lose_access') return refused(403, 'forbidden', 'would_lose_access', 'Your own role must stay on the access list. Otherwise you could no longer manage this document.');
  return verdict.allow ? save(d, verdict.policyVersion) : refuse(c, 403, 'forbidden', verdict.reasonCode);
}

const routes: ModuleRoute[] = [
  { spec: SPECS.ask, action: 'document.read', handler: async c => {
    const passages = await findPassages(reader(c), (c.req.query as z.infer<typeof AskQuery>).q);
    return ok({ answered: passages.length > 0, message: passages.length ? null : NO_ANSWER, passages });
  } },
  { spec: SPECS.source, action: 'document.read', handler: async c => {
    const found = await openPassage(reader(c), c.id);
    return found ? ok(found) : refuse(c, 404, 'not_found', 'not_found');
  } },
  { spec: SPECS.documents, action: 'library.read', handler: async c => {
    const { before } = c.req.query as z.infer<typeof PageQuery>;
    const { rows } = await c.tx.query(`SELECT d.id, d.code, CASE WHEN x.may THEN v.title END AS title, d.classification, d.readers, d.version, d.revision,
        (SELECT count(*)::int FROM knowledge_passage p WHERE p.document_id = d.id AND p.version = d.version) AS passages,
        CASE WHEN x.may THEN v.source END AS source, CASE WHEN x.may THEN v.content_hash END AS "contentHash", u.name AS "loadedBy", v.loaded_at AS "loadedAt", x.may AS "mayRead"
      FROM knowledge_document d JOIN knowledge_version v ON v.document_id = d.id AND v.version = d.version JOIN app_user u ON u.id = v.loaded_by CROSS JOIN LATERAL (SELECT $2 = ANY(d.readers) AS may) x
      WHERE d.removed_at IS NULL AND ($1::uuid IS NULL OR d.code > (SELECT code FROM knowledge_document WHERE id = $1))
      ORDER BY d.code LIMIT ${PAGE + 1}`, [before ?? null, c.access.role]);
    return ok({ items: rows.slice(0, PAGE), nextCursor: rows.length > PAGE ? rows[PAGE - 1].id : null });
  } },
  { spec: SPECS.import, action: 'document.manage', handler: async c => {
    const { source, documents } = body<typeof ImportBody>(c), items: ImportedT[] = [];
    await takeTurn(c);
    // The name each organization uses in its files belongs to the Data module.
    const { rows: [own] } = await c.tx.query('SELECT organization_code AS code FROM data_source');
    if (!own) throw new ApiError(409, 'conflict', 'source_not_set_up', 'This organization has no source set up, so its documents cannot be checked.');
    for (const d of documents) items.push(await load(c, source, own.code, d));
    return ok({ items });
  } },
  { spec: SPECS.readers, action: 'document.manage', handler: c => {
    const { readers, revision } = body<typeof ReadersBody>(c);
    return change(c, revision, readers, async (d, policyVersion) => {
      await c.tx.query('UPDATE knowledge_document SET readers = $2, revision = revision + 1 WHERE id = $1', [d.id, readers]);
      await tell(c, 'knowledge.access_changed', { documentId: d.id, before: d.readers, after: readers, policyVersion });
      return ok({ id: d.id, revision: d.revision + 1 });
    });
  } },
  { spec: SPECS.remove, action: 'document.manage', handler: c => change(c, body<typeof RemoveBody>(c).revision, null, async (d, policyVersion) => {
    await c.tx.query('UPDATE knowledge_document SET removed_at = now(), removed_by = $2, revision = revision + 1 WHERE id = $1', [d.id, c.who.userId]);
    await tell(c, 'knowledge.document_removed', { documentId: d.id, version: d.version, policyVersion });
    return ok({ removed: true });
  }) },
  { spec: SPECS.evaluation, action: 'document.read', handler: async () => ok({ evaluation }) },
];
export const knowledge: PlatformModule = { name: 'knowledge', routes };
