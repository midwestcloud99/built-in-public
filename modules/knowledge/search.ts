// The search itself: words matched by PostgreSQL full-text search. It joins word forms such as "approve" and "approval", but does not know meaning.

/**
 * $1 question, $2 organization, $3 the person's role, $4 smallest share, $5 most passages, $6 only these document codes (null for all), $7 leave out restricted documents.
 *
 * `allowed` is complete before anything is ranked, and even the word weights count only allowed passages. So a document the person may not
 * read cannot change their results in any way. A word is worth more when fewer allowed passages contain it, and most when none does.
 */
export const SEARCH = `
  WITH allowed AS MATERIALIZED (
    SELECT p.id, p.number, p.body, p.words, d.id AS document_id, d.code, d.classification, v.version, v.title
    FROM knowledge_document d
    JOIN knowledge_version v ON v.tenant_id = d.tenant_id AND v.document_id = d.id AND v.version = d.version
    JOIN knowledge_passage p ON p.tenant_id = d.tenant_id AND p.document_id = d.id AND p.version = d.version
    WHERE d.tenant_id = $2 AND $3 = ANY(d.readers) AND d.removed_at IS NULL AND NOT ($7 AND d.classification = 'restricted')),
  terms AS (SELECT quote_literal(lexeme)::tsquery AS term FROM unnest(to_tsvector('pg_catalog.english', $1))),
  weights AS (SELECT term, ln(1 + (SELECT count(*) FROM allowed)::float8 / (1 + (SELECT count(*) FROM allowed WHERE words @@ term))) AS weight FROM terms),
  scored AS (SELECT a.*, (SELECT sum(weight) FROM weights WHERE a.words @@ term) / (SELECT sum(weight) FROM weights) AS share FROM allowed a)
  SELECT id, document_id AS "documentId", code, title, version, number, body AS text, classification, round(share::numeric, 3)::float8 AS share
  FROM scored WHERE share >= $4 AND ($6::text[] IS NULL OR code = ANY($6))
  ORDER BY scored.share DESC, ts_rank(words, (SELECT string_agg(term::text, ' | ')::tsquery FROM terms), 1) DESC, code, number LIMIT $5`;

const CODE = /(?<![A-Z0-9])[A-Z]{2,6}-[A-Z]{2,6}-\d{2,4}(?!\d)/gi;
/** Document codes in a question, and the question without them. */
export function splitCodes(question: string) {
  const plain = question.replace(/[\u2010-\u2015\u2212]/g, '-');
  return { codes: [...new Set((plain.match(CODE) ?? []).map(c => c.toUpperCase()))], words: plain.replace(CODE, ' ') };
}
