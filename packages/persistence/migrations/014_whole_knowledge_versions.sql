-- Knowledge: versions are written whole, and a stricter file takes effect.

-- A version is written whole, once. The API can no longer add a passage to a version people may already have cited.
REVOKE INSERT ON knowledge_version, knowledge_passage FROM platform_api;
CREATE FUNCTION save_knowledge_version(p_document uuid, p_version int, p_title text, p_source text, p_hash text, p_by uuid, p_passages text[]) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN
    IF coalesce(cardinality(p_passages), 0) = 0 THEN RAISE 'A version needs a passage'; END IF;
    PERFORM 1 FROM knowledge_document WHERE id = p_document AND tenant_id = current_tenant() AND removed_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE 'No such document'; END IF;
    IF EXISTS (SELECT 1 FROM knowledge_version WHERE document_id = p_document AND version >= p_version) THEN RAISE 'This version or a later one already exists'; END IF;
    INSERT INTO knowledge_version (tenant_id, document_id, version, title, source, content_hash, loaded_by) VALUES (current_tenant(), p_document, p_version, p_title, p_source, p_hash, p_by);
    INSERT INTO knowledge_passage (id, tenant_id, document_id, version, number, body) SELECT gen_random_uuid(), current_tenant(), p_document, p_version, n, body FROM unnest(p_passages) WITH ORDINALITY AS p(body, n);
  END $$;
-- It only tightens: nothing here can make a document internal again.
CREATE FUNCTION restrict_document(p_document uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE knowledge_document SET classification = 'restricted' WHERE id = p_document AND tenant_id = current_tenant() $$;
REVOKE ALL ON FUNCTION save_knowledge_version(uuid, int, text, text, text, uuid, text[]), restrict_document(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION save_knowledge_version(uuid, int, text, text, text, uuid, text[]), restrict_document(uuid) TO platform_api;
