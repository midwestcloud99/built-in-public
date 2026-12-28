// Parties in three layers: every row as received (bronze), the cleaned row (silver), and one record for each real party (gold). matching.ts decides who is the same.
// Text of a restricted row is used to match it, in this process, and goes nowhere else: not into an answer, an event or a policy decision.
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { ApiError, authorize, judge, notFound, ok, recorded, refuse, tell, type Ctx, type ModuleRoute } from '../../packages/module-kit/index.ts';
import { sha256 } from '../../packages/security/credentials.ts';
import { SPECS, type PartyDecideBody, type PartyImportBody } from './contract.ts';
import { CsvError, parseCsv } from './csv.ts';
import { compare, judgeParty, PARTY_FIELDS, PARTY_REQUIRED, sameParty, type Clean, type Grams, type Verdict } from './matching.ts';

const MAX_ROWS = 1000, MAX_COLUMNS = 40, /** Questions one row may raise. */ MAX_ASKED = 3;
/** The same turn as a work import (index.ts): one import or decision at a time in an organization, so each sees everything the one before it saved. */
const takeTurn = (c: Ctx) => c.tx.query("SELECT pg_advisory_xact_lock(hashtextextended('data:' || $1, 7403))", [c.who.tenantId]);

/** The header and the rows, or a refusal of the whole file. The message never repeats what the file holds. */
function readFile(csv: string) {
  const refused = (message: string) => new ApiError(422, 'invalid', 'invalid_csv', message);
  try {
    const [header, ...rows] = parseCsv(csv), columns = (header?.fields ?? []).map(x => x.trim());
    if (!columns.length || !rows.length) throw refused('The file needs a header and at least one row.');
    if (PARTY_REQUIRED.some(f => !columns.includes(f))) throw refused(`The first row must be a header that names at least ${PARTY_REQUIRED.join(' and ')}. These are read: ${PARTY_FIELDS.join(', ')}.`);
    if (columns.length > MAX_COLUMNS || columns.some(x => !x || x.length > 100)) throw refused(`The header needs 1 to ${MAX_COLUMNS} named columns of at most 100 characters.`);
    if (new Set(columns).size !== columns.length) throw refused('Two columns have the same name.');
    if (rows.length > MAX_ROWS) throw refused(`A file can have at most ${MAX_ROWS} rows.`);
    return { columns, rows };
  } catch (e) { throw e instanceof CsvError ? refused(e.message) : e; }
}

const IMPORT = `SELECT b.id, b.source, b.file_name AS "fileName", b.file_hash AS "fileHash", b.file_rows AS rows, n.accepted, n.duplicates, n.quarantined, u.name AS "importedBy", b.created_at AS "createdAt",
  (SELECT count(*)::int FROM party_merge g JOIN party_silver s ON s.id = g.silver_id JOIN party_bronze r ON r.id = s.bronze_id WHERE r.batch_id = b.id AND g.rule <> 'accepted') AS merged,
  (SELECT count(*)::int FROM party_match m JOIN party_silver s ON s.id = m.right_silver JOIN party_bronze r ON r.id = s.bronze_id WHERE r.batch_id = b.id) AS proposed
  FROM party_batch b JOIN app_user u ON u.id = b.imported_by
  CROSS JOIN LATERAL (SELECT count(*) FILTER (WHERE outcome = 'accepted')::int AS accepted, count(*) FILTER (WHERE outcome = 'duplicate')::int AS duplicates,
    count(*) FILTER (WHERE outcome = 'quarantined')::int AS quarantined FROM party_bronze r WHERE r.batch_id = b.id) n`;
/** Whether a row's text may be shown: neither the row nor the record it belongs to is restricted. */
const open = (s: string) => `(${s}.classification = 'internal' AND (SELECT x.classification FROM party_gold x WHERE x.id = ${s}.gold_id) = 'internal')`;
/** A cleaned row as people may see it. A restricted row, and every row of a restricted record, keeps its place, its source and the label, and shows no text. */
const ROW = (s: string) => `json_build_object('silverId', ${s}.id, 'goldId', ${s}.gold_id, 'source', ${s}.source, 'externalId', ${s}.external_id, 'classification', CASE WHEN ${open(s)} THEN 'internal' ELSE 'restricted' END,
  'name', CASE WHEN ${open(s)} THEN ${s}.name END, 'email', CASE WHEN ${open(s)} THEN ${s}.email END, 'phone', CASE WHEN ${open(s)} THEN ${s}.phone END, 'postcode', CASE WHEN ${open(s)} THEN ${s}.postcode END,
  'file', (SELECT json_build_object('importId', f.id, 'fileName', f.file_name, 'row', w0.row_number) FROM party_bronze w0 JOIN party_batch f ON f.id = w0.batch_id WHERE w0.id = ${s}.bronze_id))`;
const MATCH = `SELECT m.id, m.status, 'name_postcode' AS rule, m.score::float8 AS score, m.reasons, ${ROW('l')} AS left, ${ROW('r')} AS right, p.name AS "proposedBy", m.proposed_by AS "proposedById", d.name AS "decidedBy", m.decided_at AS "decidedAt", m.created_at AS "createdAt"
  FROM party_match m JOIN party_silver l ON l.id = m.left_silver JOIN party_silver r ON r.id = m.right_silver JOIN app_user p ON p.id = m.proposed_by LEFT JOIN app_user d ON d.id = m.decided_by`;
/** The name of a record is that of the first row it was made from. A record with a restricted row shows none. */
const GOLD = `SELECT g.id, g.classification, CASE WHEN g.classification = 'internal' THEN (SELECT s.name FROM party_silver s WHERE s.gold_id = g.id ORDER BY s.seq LIMIT 1) END AS name,
  (SELECT count(*)::int FROM party_silver s WHERE s.gold_id = g.id) AS rows, (SELECT coalesce(array_agg(DISTINCT s.source ORDER BY s.source), '{}') FROM party_silver s WHERE s.gold_id = g.id) AS sources
  FROM party_gold g WHERE g.merged_into IS NULL`;
const COUNTS = `count(DISTINCT b.id)::int AS files, count(r.id)::int AS received, count(r.id) FILTER (WHERE r.outcome = 'accepted')::int AS accepted, count(r.id) FILTER (WHERE r.outcome = 'quarantined')::int AS quarantined,
  count(r.id) FILTER (WHERE r.outcome = 'duplicate')::int AS duplicates, count(s.id)::int AS silver`;
const FROM = 'FROM party_batch b LEFT JOIN party_bronze r ON r.batch_id = b.id LEFT JOIN party_silver s ON s.bronze_id = r.id';

/** Two records become one: the rows of `drop` move to `keep`, and `drop` says where it went. The label of the one that stays goes up if the other was restricted. */
async function absorb(c: Ctx, keep: string, drop: string) {
  await c.tx.query('UPDATE party_silver SET gold_id = $1 WHERE gold_id = $2', [keep, drop]);
  await c.tx.query('UPDATE party_gold SET merged_into = $1 WHERE id = $2 OR merged_into = $2', [keep, drop]);
  await c.tx.query("UPDATE party_gold g SET classification = 'restricted' WHERE g.id = $1 AND g.classification = 'internal' AND EXISTS (SELECT 1 FROM party_silver s WHERE s.gold_id = g.id AND s.classification = 'restricted')", [keep]);
}
/** A question about two rows that are in one record by now needs no answer. */
const settle = (c: Ctx) => c.tx.query("UPDATE party_match m SET status = 'settled' FROM party_silver l, party_silver r WHERE m.status = 'proposed' AND l.id = m.left_silver AND r.id = m.right_silver AND l.gold_id = r.gold_id");

type Known = Clean & { id: string; goldId: string; source: string };
const rank = (v: Verdict) => v.rule === 'exact_email' ? 3 : v.rule === 'exact_phone' ? 2 : v.score;

export const partyRoutes: ModuleRoute[] = [
  { spec: SPECS.partyImport, action: 'data.import', handler: async c => {
    const { source, fileName, csv } = c.req.body as z.infer<typeof PartyImportBody>, id = randomUUID(), { columns, rows } = readFile(csv);
    const verdict = await authorize(c, 'data.import', id);
    if (!verdict.allow) return refuse(c, 403, 'forbidden', verdict.reasonCode);
    await takeTurn(c);
    await c.tx.query('INSERT INTO party_batch (id, tenant_id, source, file_name, content, file_hash, columns, file_rows, imported_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [id, c.who.tenantId, source, fileName, csv, sha256(csv), columns, rows.length, c.who.userId]);
    const all = new Map<string, Known>((await c.tx.query('SELECT id, gold_id AS "goldId", source, external_id AS "externalId", name, name_key AS "nameKey", email, phone, postcode, classification FROM party_silver ORDER BY seq')).rows.map(k => [k.id, k]));
    const pairs: { l: string; r: string; status: string }[] = (await c.tx.query("SELECT left_silver AS l, right_silver AS r, status FROM party_match WHERE status IN ('proposed','rejected')")).rows;
    // Asked about the records as they are now: a pair that was rejected keeps its two records apart, whichever of their rows a new one resembles.
    const between = (a: string, b: string, only?: string) => pairs.some(p => { const x = all.get(p.l)!.goldId, y = all.get(p.r)!.goldId; return (!only || p.status === only) && ((x === a && y === b) || (x === b && y === a)); });
    const mine = new Map([...all.values()].filter(k => k.source === source).map(k => [k.externalId, k]));
    const bronze: Record<string, unknown>[] = [], silver: Known[] = [], golds: string[] = [], absorbed: [keep: string, drop: string][] = [], raised = new Set<string>();
    // For this import only: which landed row each accepted row came from, and the letter groups of each name, taken once.
    const landedAs = new Map<string, string>(), grams: Grams = new Map();
    const merges: Record<string, unknown>[] = [], asked: Record<string, unknown>[] = [];
    for (const { row, fields } of rows) {
      const bronzeId = randomUUID(), judged = judgeParty(columns, fields), saved = 'ok' in judged ? mine.get(judged.ok.externalId) : judged.externalId ? mine.get(judged.externalId) : undefined;
      const land = (outcome: string, more: object = {}) => bronze.push({ id: bronzeId, row, raw: fields, outcome, reason: null, duplicateOf: null, ...more });
      /** What any row calls restricted stays so, also when the row itself cannot be used. */
      const raise = () => { if (saved && saved.classification === 'internal') { saved.classification = 'restricted'; raised.add(saved.id); } };
      if (!('ok' in judged)) { if (judged.sensitive) raise(); land('quarantined', { reason: judged.reason }); continue; }
      if (saved) {
        if (sameParty(saved, judged.ok)) land('duplicate', { duplicateOf: saved.id });
        else { if (judged.ok.classification === 'restricted') raise(); land('quarantined', { reason: 'conflicting_record' }); }
        continue;
      }
      // The closest row of each record so far.
      const me: Known = { ...judged.ok, id: randomUUID(), source, goldId: '' }, best = new Map<string, { other: Known; v: Verdict }>();
      for (const other of all.values()) { const v = compare(me, other, grams), b = best.get(other.goldId); if (v.decision !== 'apart' && (!b || rank(v) > rank(b.v))) best.set(other.goldId, { other, v }); }
      const ranked = [...best.values()].sort((a, b) => rank(b.v) - rank(a.v)), [first, ...more] = ranked.filter(x => x.v.decision === 'merge');
      const because = (x: { other: Known; v: Verdict }) => merges.push({ silverId: me.id, otherId: x.other.id, rule: x.v.rule, score: x.v.score });
      if (!first) golds.push(me.goldId = randomUUID());
      else {
        me.goldId = first.other.goldId; because(first);
        // The row is the same as rows of two records, so those are one. Not if a person has said they are not.
        for (const x of more) { const drop = x.other.goldId; if (drop === me.goldId || between(me.goldId, drop, 'rejected')) continue;
          for (const k of all.values()) if (k.goldId === drop) k.goldId = me.goldId;
          absorbed.push([me.goldId, drop]); because(x); }
      }
      all.set(me.id, me); mine.set(me.externalId, me); silver.push(me); land('accepted', { silverId: me.id }); landedAs.set(me.id, bronzeId);
      let n = 0;
      for (const x of ranked) { if (x.v.decision !== 'ask' || n >= MAX_ASKED || x.other.goldId === me.goldId || between(me.goldId, x.other.goldId)) continue;
        pairs.push({ l: x.other.id, r: me.id, status: 'proposed' }); asked.push({ id: randomUUID(), left: x.other.id, right: me.id, score: x.v.score, reasons: x.v.reasons }); n++; }
    }
    const restricted = [...new Set([...all.values()].filter(k => k.classification === 'restricted').map(k => k.goldId))];
    await c.tx.query("INSERT INTO party_gold (id, tenant_id, classification) SELECT g, $1, CASE WHEN g = ANY($3::uuid[]) THEN 'restricted' ELSE 'internal' END FROM unnest($2::uuid[]) AS g", [c.who.tenantId, golds, restricted]);
    const landRows = (those: Record<string, unknown>[]) => c.tx.query(`INSERT INTO party_bronze (id, tenant_id, batch_id, row_number, raw, outcome, reason, duplicate_of)
      SELECT id, $1, $2, "row", raw, outcome, reason, "duplicateOf" FROM jsonb_to_recordset($3) AS r(id uuid, "row" int, raw jsonb, outcome text, reason text, "duplicateOf" uuid)`, [c.who.tenantId, id, JSON.stringify(those)]);
    await landRows(bronze.filter(b => b.outcome !== 'duplicate'));
    await c.tx.query(`INSERT INTO party_silver (id, tenant_id, bronze_id, source, external_id, name, name_key, email, phone, postcode, classification, gold_id)
      SELECT id, $1, "bronzeId", source, "externalId", name, "nameKey", email, phone, postcode, classification, "goldId" FROM jsonb_to_recordset($2) AS r(n int, id uuid, "bronzeId" uuid, source text, "externalId" text, name text, "nameKey" text, email text, phone text, postcode text, classification text, "goldId" uuid) ORDER BY n`,
    [c.who.tenantId, JSON.stringify(silver.map((s, n) => ({ ...s, n, bronzeId: landedAs.get(s.id)! })))]);
    await landRows(bronze.filter(b => b.outcome === 'duplicate'));
    await c.tx.query("UPDATE party_silver SET classification = 'restricted' WHERE id = ANY($1::uuid[])", [[...raised]]);
    for (const [keep, drop] of absorbed) await absorb(c, keep, drop);
    await c.tx.query("UPDATE party_gold SET classification = 'restricted' WHERE id = ANY($1::uuid[]) AND classification = 'internal'", [restricted]);
    await c.tx.query(`INSERT INTO party_merge (tenant_id, silver_id, other_silver_id, rule, score) SELECT $1, "silverId", "otherId", rule, score FROM jsonb_to_recordset($2) AS r("silverId" uuid, "otherId" uuid, rule text, score numeric)`, [c.who.tenantId, JSON.stringify(merges)]);
    await c.tx.query(`INSERT INTO party_match (id, tenant_id, left_silver, right_silver, score, reasons, proposed_by) SELECT id, $1, "left", "right", score, reasons, $3 FROM jsonb_to_recordset($2) AS r(id uuid, "left" uuid, "right" uuid, score numeric, reasons jsonb)`, [c.who.tenantId, JSON.stringify(asked), c.who.userId]);
    await settle(c);
    const touched = new Set([...silver.map(s => s.goldId), ...[...raised].map(r => all.get(r)!.goldId)]);
    const { rows: [loaded] } = await c.tx.query(`${IMPORT} WHERE b.id = $1`, [id]);
    // Counts and identifiers only. Which records became restricted is said by their identifiers.
    await tell(c, 'party.ingested', { importId: id, source, fileHash: loaded.fileHash, accepted: loaded.accepted, duplicates: loaded.duplicates, quarantined: loaded.quarantined, merged: loaded.merged, proposed: loaded.proposed, restrictedRecords: restricted.filter(g => touched.has(g)), policyVersion: verdict.policyVersion });
    return ok(loaded, 201);
  } },
  { spec: SPECS.partyImportDetail, action: 'data.read', handler: async c => {
    const { rows: [found] } = await c.tx.query(`${IMPORT} WHERE b.id = $1`, [c.id]);
    if (!found) return notFound(c, 'data.read', c.id);
    const { rows } = await c.tx.query(`SELECT r.row_number AS row, r.id AS "bronzeId", r.outcome, r.reason, coalesce(s.id, r.duplicate_of) AS "silverId", coalesce(s.gold_id, d.gold_id) AS "goldId"
      FROM party_bronze r LEFT JOIN party_silver s ON s.bronze_id = r.id LEFT JOIN party_silver d ON d.id = r.duplicate_of WHERE r.batch_id = $1 ORDER BY r.row_number`, [c.id]);
    return ok({ ...found, outcomes: rows });
  } },
  // One statement, so an import saved meanwhile cannot appear in only some of the numbers.
  { spec: SPECS.partyLayers, action: 'data.read', handler: async c => ok((await c.tx.query(`
    WITH per AS (SELECT b.source, ${COUNTS} ${FROM} GROUP BY b.source), files AS (SELECT b.file_rows, (SELECT count(*) FROM party_bronze r WHERE r.batch_id = b.id) AS landed FROM party_batch b),
      bronze AS (SELECT coalesce(sum(files), 0)::int AS files, coalesce(sum(received), 0)::int AS received, coalesce(sum(accepted), 0)::int AS accepted, coalesce(sum(quarantined), 0)::int AS quarantined, coalesce(sum(duplicates), 0)::int AS duplicates FROM per),
      silver AS (SELECT count(*)::int AS rows, count(*) FILTER (WHERE classification = 'restricted')::int AS restricted, count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM party_gold g WHERE g.id = s.gold_id AND g.merged_into IS NULL))::int AS lost FROM party_silver s),
      gold AS (SELECT count(*)::int AS records, count(*) FILTER (WHERE classification = 'restricted')::int AS restricted, count(*) FILTER (WHERE (SELECT count(*) FROM party_silver s WHERE s.gold_id = g.id) > 1)::int AS "fromSeveral",
        count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM party_silver s WHERE s.gold_id = g.id))::int AS empty FROM party_gold g WHERE g.merged_into IS NULL)
    SELECT NOT EXISTS (SELECT 1 FROM files WHERE landed <> file_rows) AND bronze.accepted = silver.rows AND bronze.received = silver.rows + bronze.quarantined + bronze.duplicates AND silver.lost = 0 AND gold.empty = 0 AS balanced,
      to_json(bronze) AS bronze, json_build_object('rows', silver.rows, 'restricted', silver.restricted) AS silver, json_build_object('records', gold.records, 'restricted', gold.restricted, 'fromSeveral', gold."fromSeveral") AS gold,
      json_build_object('autoMerged', (SELECT count(*) FROM party_merge WHERE rule <> 'accepted'), 'byRule', (SELECT coalesce(json_object_agg(rule, n), '{}') FROM (SELECT rule, count(*) AS n FROM party_merge WHERE rule <> 'accepted' GROUP BY rule ORDER BY rule) x),
        'acceptedByPerson', (SELECT count(*) FROM party_match WHERE status = 'accepted'), 'waiting', (SELECT count(*) FROM party_match WHERE status = 'proposed'), 'keptApart', (SELECT count(*) FROM party_match WHERE status = 'rejected')) AS matching,
      (SELECT coalesce(json_object_agg(reason, n), '{}') FROM (SELECT reason, count(*) AS n FROM party_bronze WHERE reason IS NOT NULL GROUP BY reason ORDER BY reason) x) AS reasons,
      (SELECT coalesce(json_agg(to_json(per) ORDER BY per.source), '[]') FROM per) AS sources FROM bronze, silver, gold`)).rows[0]) },
  { spec: SPECS.partySources, action: 'data.read', handler: async c => {
    const { rows: sources } = await c.tx.query(`SELECT b.source, max(b.created_at) AS "lastLoadedAt", ${COUNTS} ${FROM} GROUP BY b.source ORDER BY b.source`), { rows: loads } = await c.tx.query(`${IMPORT} ORDER BY b.created_at DESC, b.id DESC LIMIT 500`);
    return ok({ items: sources.map(s => ({ ...s, loads: loads.filter(l => l.source === s.source) })) });
  } },
  { spec: SPECS.partyMatches, action: 'data.read', handler: async c => ok({ items: (await c.tx.query(`(${MATCH} WHERE m.status = 'proposed' ORDER BY m.score DESC, m.id LIMIT 200) UNION ALL (${MATCH} WHERE m.status <> 'proposed' ORDER BY coalesce(m.decided_at, m.created_at) DESC, m.id LIMIT 100)`)).rows }) },
  { spec: SPECS.partyDecide, action: 'mapping.approve', handler: async c => {
    const { accept } = c.req.body as z.infer<typeof PartyDecideBody>;
    await takeTurn(c);
    const { rows: [m] } = await c.tx.query(`SELECT m.status, m.score, m.left_silver AS "left", m.right_silver AS "right", m.proposed_by AS "proposedBy", l.gold_id AS keep, r.gold_id AS "drop",
      ARRAY(SELECT b.imported_by FROM party_silver s JOIN party_bronze w ON w.id = s.bronze_id JOIN party_batch b ON b.id = w.batch_id WHERE s.id IN (m.left_silver, m.right_silver)) AS importers
      FROM party_match m JOIN party_silver l ON l.id = m.left_silver JOIN party_silver r ON r.id = m.right_silver WHERE m.id = $1`, [c.id]);
    if (!m) return notFound(c, 'mapping.approve', c.id);
    // The same rule as for a column mapping: a reviewer, and never the person whose work is judged. Here that is whoever imported either of the two rows.
    const verdict = await authorize(c, 'mapping.approve', c.id, { id: c.id, proposerId: m.importers.includes(c.who.userId) ? c.who.userId : m.proposedBy, status: m.status === 'proposed' ? 'proposed' : 'decided' });
    if (!verdict.allow) return refuse(c, verdict.reasonCode === 'not_awaiting_decision' ? 409 : 403, verdict.reasonCode === 'not_awaiting_decision' ? 'conflict' : 'forbidden', verdict.reasonCode);
    await c.tx.query('UPDATE party_match SET status = $2, decided_by = $3, decided_at = now() WHERE id = $1', [c.id, accept ? 'accepted' : 'rejected', c.who.userId]);
    if (accept) {
      await absorb(c, m.keep, m.drop);
      await c.tx.query("INSERT INTO party_merge (tenant_id, silver_id, other_silver_id, rule, score, match_id) VALUES ($1,$2,$3,'accepted',$4,$5)", [c.who.tenantId, m.right, m.left, m.score, c.id]);
      await settle(c);
    }
    await tell(c, accept ? 'party.match_accepted' : 'party.match_rejected', { matchId: c.id, goldId: m.keep, ...(accept ? { mergedGoldId: m.drop } : { otherGoldId: m.drop }), score: Number(m.score), policyVersion: verdict.policyVersion });
    return ok((await c.tx.query(`${MATCH} WHERE m.id = $1`, [c.id])).rows[0]);
  } },
  { spec: SPECS.partyGold, action: 'data.read', handler: async c => ok({ items: (await c.tx.query(`SELECT * FROM (${GOLD}) g ORDER BY g.rows DESC, g.id LIMIT 200`)).rows }) },
  { spec: SPECS.partyLineage, action: 'data.read', handler: async c => {
    // A record that was merged into another answers with the one it became.
    const { rows: [found] } = await c.tx.query(`${GOLD} AND g.id = (SELECT coalesce(x.merged_into, x.id) FROM party_gold x WHERE x.id = $1)`, [c.id]);
    if (!found) return notFound(c, 'data.read', c.id);
    const { rows } = await c.tx.query(`SELECT ${ROW('s')} AS shown, s.bronze_id AS "bronzeId", b.columns, CASE WHEN ${open('s')} THEN w.raw END AS raw, b.file_hash AS "fileHash", u.name AS "importedBy", CASE WHEN ${open('s')} THEN s.name_key END AS "nameKey",
      (SELECT json_build_object('rule', g.rule, 'score', g.score::float8, 'otherSilverId', CASE WHEN g.silver_id = s.id THEN g.other_silver_id ELSE g.silver_id END, 'decidedBy', (SELECT d.name FROM party_match m JOIN app_user d ON d.id = m.decided_by WHERE m.id = g.match_id))
        FROM party_merge g WHERE g.silver_id = s.id ORDER BY g.created_at, g.id LIMIT 1) AS joined
      FROM party_silver s JOIN party_bronze w ON w.id = s.bronze_id JOIN party_batch b ON b.id = w.batch_id JOIN app_user u ON u.id = b.imported_by WHERE s.gold_id = $1 ORDER BY s.seq`, [found.id]);
    return ok({ ...found, members: rows.map(({ shown, ...more }) => ({ ...shown, ...more })) });
  } },
];
