// What the data routes accept and return. The portal page and later modules use the same types.
import { z } from 'zod';
import { page, PageQuery, text, type RouteSpec } from '../../packages/contracts/index.ts';
import { FIELDS, MAX_REQUEST_BYTES } from './fields.ts';

const PATH = '/api/v1/modules/data';
const id = z.uuid(), at = z.iso.datetime(), hash = z.string().regex(/^[0-9a-f]{64}$/), count = z.int().min(0);
const Fields = z.record(z.enum(FIELDS), z.string().min(1).max(100));
export const Mapping = z.object({
  id, version: z.int(), status: z.enum(['proposed', 'approved', 'replaced']), fields: Fields, /** Columns in the file that are not loaded. */ ignored: z.array(z.string()),
  proposedBy: z.string(), proposedById: id, approvedBy: z.string().nullable(),
});
export const Import = z.object({
  id, fileName: z.string(), fileHash: hash, status: z.enum(['held', 'loaded']), rows: count, accepted: count, duplicates: count, quarantined: count,
  /** 1 is the standard format. Null while the file is held. */
  mappingVersion: z.int().nullable(),
  /** The mapping used, or for a held file the one waiting for approval. Null for the standard format. */
  mapping: Mapping.nullable(),
  /** For a held file: every file waiting with the same columns. Approving the mapping loads them all. Empty once loaded. */
  waiting: z.array(z.object({ id, fileName: z.string() })),
  columns: z.array(z.string()), missingColumns: z.array(z.string()), unknownColumns: z.array(z.string()),
  importedBy: z.string(), createdAt: at, loadedAt: at.nullable(),
});
/** `row` counts from the header as 1, as a spreadsheet does. `detail` says why a row was quarantined or, for any other row, why the text of its case is hidden although the row calls it internal. */
export const ImportRow = z.object({ row: z.int(), outcome: z.enum(['accepted', 'duplicate', 'quarantined']), reference: z.string().nullable(), reason: z.string().nullable(), detail: z.string().nullable(), caseId: id.nullable() });
export const ImportDetail = Import.extend({ outcomes: z.array(ImportRow) });
/**
 * An imported case, for later modules. It never holds an expected answer. `summary` is null for a restricted case:
 * reading that text will need its own permission, which does not exist yet.
 */
export const Case = z.object({
  id, reference: z.string(), openedAt: at, firstAssignedAt: at, reassignments: count, triageMinutes: count,
  classification: z.enum(['internal', 'restricted']), summary: z.string().nullable(),
  source: z.object({ importId: id, fileName: z.string(), fileHash: hash, row: z.int(), mappingVersion: z.int() }),
});
export const Reconciliation = z.object({
  /** True when every row of every loaded file has one outcome, and every accepted row has its case. */
  balanced: z.boolean(),
  files: z.object({ loaded: count, held: count }),
  rows: z.object({ inLoadedFiles: count, accepted: count, duplicates: count, quarantined: count }),
  reasons: z.record(z.string(), count),
  cases: z.object({ total: count, internal: count, restricted: count, reassigned: count, reassignments: count, triageMinutes: count, medianMinutesToFirstAssignment: z.number().nullable() }),
});
export type MappingT = z.infer<typeof Mapping>;
export type ImportT = z.infer<typeof Import>;
export type ImportDetailT = z.infer<typeof ImportDetail>;
export type CaseT = z.infer<typeof Case>;
export type ReconciliationT = z.infer<typeof Reconciliation>;

/** `csv` is the file's text, unchanged. Its hash is taken from exactly what is sent. */
export const ImportBody = z.strictObject({ fileName: text(1, 120), csv: z.string().min(1).max(MAX_REQUEST_BYTES).refine(s => !/\p{Surrogate}/u.test(s), 'Contains a broken character') });
export const MappingBody = z.strictObject({ fields: Fields });

/** The files the approver was shown. If others are waiting by then, nothing is approved. */
export const ApproveBody = z.strictObject({ importIds: z.array(id).min(1).max(100) });

// Parties: customers, suppliers or members as several source systems hold them (parties.ts). A restricted row or record never shows its text: name, email, phone and postcode are null.
const sourceCode = z.string().regex(/^[a-z][a-z0-9-]{1,23}$/, 'A short code such as crm or billing'), score = z.number().min(0).max(1), label = z.enum(['internal', 'restricted']);
export const PartyImportBody = z.strictObject({ source: sourceCode, fileName: text(1, 120), csv: ImportBody.shape.csv });
export const PartyImport = z.object({ id, source: z.string(), fileName: z.string(), fileHash: hash, rows: count, accepted: count, duplicates: count, quarantined: count,
  /** Rows of this file that joined an existing record without a person, and questions it raised for a person. */ merged: count, proposed: count, importedBy: z.string(), createdAt: at });
/** Forward lineage: what became of each row. `row` counts from the header as 1. */
export const PartyImportDetail = PartyImport.extend({ outcomes: z.array(z.object({ row: z.int(), bronzeId: id, outcome: z.enum(['accepted', 'duplicate', 'quarantined']), reason: z.string().nullable(), silverId: id.nullable(), goldId: id.nullable() })) });
const PartyCounts = z.object({ files: count, received: count, accepted: count, quarantined: count, duplicates: count, silver: count });
export const PartyLayers = z.object({
  /** True when every received row has one outcome, every accepted row has its cleaned row, and every cleaned row belongs to one record. */
  balanced: z.boolean(),
  bronze: z.object({ files: count, received: count, accepted: count, quarantined: count, duplicates: count }),
  silver: z.object({ rows: count, restricted: count }),
  gold: z.object({ records: count, restricted: count, /** Records made from more than one row. */ fromSeveral: count }),
  matching: z.object({ autoMerged: count, byRule: z.record(z.string(), count), acceptedByPerson: count, waiting: count, keptApart: count }),
  /** Why rows were quarantined. */ reasons: z.record(z.string(), count),
  sources: z.array(PartyCounts.extend({ source: z.string() })),
});
export const PartySource = PartyCounts.extend({ source: z.string(), lastLoadedAt: at, loads: z.array(PartyImport) });
export const PartyRow = z.object({ silverId: id, goldId: id, source: z.string(), externalId: z.string(), classification: label, name: z.string().nullable(), email: z.string().nullable(), phone: z.string().nullable(), postcode: z.string().nullable(),
  file: z.object({ importId: id, fileName: z.string(), row: z.int() }) });
const MatchReasons = z.object({ email: z.boolean(), phone: z.boolean(), name: score, postcode: z.enum(['same', 'different', 'unknown']) });
export const PartyMatch = z.object({ id, status: z.enum(['proposed', 'accepted', 'rejected', 'settled']), rule: z.literal('name_postcode'), score, reasons: MatchReasons, left: PartyRow, right: PartyRow,
  /** Whose import raised the question. That person cannot decide it. */ proposedBy: z.string(), proposedById: id, decidedBy: z.string().nullable(), decidedAt: at.nullable(), createdAt: at });
export const PartyDecideBody = z.strictObject({ accept: z.boolean() });
export const PartyGold = z.object({ id, classification: label, name: z.string().nullable(), rows: count, sources: z.array(z.string()) });
/** Backward lineage: the rows a record was made from, each with the row as received and why it is in this record. `raw` is null for a restricted row. */
export const PartyLineage = PartyGold.extend({ members: z.array(PartyRow.extend({ bronzeId: id, columns: z.array(z.string()), raw: z.array(z.string()).nullable(), fileHash: hash, importedBy: z.string(), nameKey: z.string().nullable(),
  joined: z.object({ rule: z.enum(['exact_email', 'exact_phone', 'name_postcode', 'accepted']), score, otherSilverId: id, decidedBy: z.string().nullable() }).nullable() })) });
export type PartyImportT = z.infer<typeof PartyImport>;
export type PartyImportDetailT = z.infer<typeof PartyImportDetail>;
export type PartyLayersT = z.infer<typeof PartyLayers>;
export type PartySourceT = z.infer<typeof PartySource>;
export type PartyRowT = z.infer<typeof PartyRow>;
export type PartyMatchT = z.infer<typeof PartyMatch>;
export type PartyGoldT = z.infer<typeof PartyGold>;
export type PartyLineageT = z.infer<typeof PartyLineage>;

export const SPECS = {
  partyImport: { method: 'POST', path: `${PATH}/parties/imports`, summary: 'Import party records from one source system; every row lands as received, is cleaned and is matched', idempotent: true, body: PartyImportBody, response: PartyImport, status: 201 },
  partyImportDetail: { method: 'GET', path: `${PATH}/parties/imports/:id`, summary: 'One party file and what became of each row', response: PartyImportDetail, status: 200 },
  partyLayers: { method: 'GET', path: `${PATH}/parties/layers`, summary: 'Bronze, silver and gold counts for parties, overall and for each source system', response: PartyLayers, status: 200 },
  partySources: { method: 'GET', path: `${PATH}/parties/sources`, summary: 'Source systems of party records, with their loads', response: z.object({ items: z.array(PartySource) }), status: 200 },
  partyMatches: { method: 'GET', path: `${PATH}/parties/matches`, summary: 'Pairs of rows that may be the same party: those waiting for a person first, then the newest 100 that are settled', response: z.object({ items: z.array(PartyMatch) }), status: 200 },
  partyDecide: { method: 'POST', path: `${PATH}/parties/matches/:id/decide`, summary: 'Accept a pair as one party, or keep the two apart for good; not by the person whose import raised it', idempotent: true, body: PartyDecideBody, response: PartyMatch, status: 200 },
  partyGold: { method: 'GET', path: `${PATH}/parties/gold`, summary: 'Party records after matching, the largest first, at most 200', response: z.object({ items: z.array(PartyGold) }), status: 200 },
  partyLineage: { method: 'GET', path: `${PATH}/parties/gold/:id`, summary: 'One party record and the rows and files it was made from', response: PartyLineage, status: 200 },
  imports: { method: 'GET', path: `${PATH}/imports`, summary: 'Imported files, 100 per page', query: PageQuery, response: page(Import), status: 200 },
  detail: { method: 'GET', path: `${PATH}/imports/:id`, summary: 'One file and what happened to each row', response: ImportDetail, status: 200 },
  import: { method: 'POST', path: `${PATH}/imports`, summary: 'Import a CSV file; one with unexpected columns is held', idempotent: true, body: ImportBody, response: Import, status: 201 },
  propose: { method: 'POST', path: `${PATH}/imports/:id/mapping`, summary: 'Propose how a held file\'s columns fill the fields; replaces an open proposal', idempotent: true, body: MappingBody, response: Import, status: 201 },
  approve: { method: 'POST', path: `${PATH}/mappings/:id/approve`, summary: 'Approve a mapping proposed by someone else, and load the files waiting for it', idempotent: true, body: ApproveBody, response: z.object({ imports: z.array(Import) }), status: 200 },
  cases: { method: 'GET', path: `${PATH}/cases`, summary: 'Imported cases with their source, 100 per page', query: PageQuery, response: page(Case), status: 200 },
  reconciliation: { method: 'GET', path: `${PATH}/reconciliation`, summary: 'Totals computed from the saved records', response: Reconciliation, status: 200 },
} satisfies Record<string, RouteSpec>;
