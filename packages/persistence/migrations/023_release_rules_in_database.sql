-- Engineering: the database keeps the release rules itself, so the API's login cannot get around them.
-- These are added to the tenant rule. The API's own checks stay, because only they can explain a refusal.

-- A release starts as proposed, and is decided once. Whoever approves it did not work on it, and saw all the evidence there is.
CREATE POLICY starts_proposed ON release AS RESTRICTIVE FOR INSERT TO platform_api WITH CHECK (status = 'proposed');
CREATE POLICY decided_once ON release AS RESTRICTIVE FOR UPDATE TO platform_api USING (status = 'proposed') WITH CHECK (status <> 'approved' OR (
  NOT EXISTS (SELECT 1 FROM release_evidence e WHERE e.tenant_id = release.tenant_id AND e.release_id = release.id AND e.reported_by = release.decided_by)
  AND NOT EXISTS (SELECT 1 FROM release_evidence e WHERE e.tenant_id = release.tenant_id AND e.release_id = release.id AND e.id <> ALL (release.seen_evidence))));
-- Evidence is added only while a release waits.
CREATE POLICY reported_while_open ON release_evidence AS RESTRICTIVE FOR INSERT TO platform_api WITH CHECK (
  EXISTS (SELECT 1 FROM release r WHERE r.tenant_id = release_evidence.tenant_id AND r.id = release_evidence.release_id AND r.status = 'proposed'));

-- What the platform saw for itself is written here, when a release is proposed. The API's login cannot add it: such rows are left out.
-- They are not an error, because the version before this one writes them itself, and has to keep working if someone goes back to it.
CREATE FUNCTION skip_platform_evidence() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
CREATE TRIGGER platform_evidence_is_ours BEFORE INSERT ON release_evidence FOR EACH ROW WHEN (NEW.reported_by IS NULL AND current_user = 'platform_api') EXECUTE FUNCTION skip_platform_evidence();
CREATE FUNCTION record_platform_evidence() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$ BEGIN
  INSERT INTO release_evidence (id, tenant_id, release_id, kind, outcome, note)
    SELECT gen_random_uuid(), NEW.tenant_id, NEW.id, 'contract', 'recorded', 'The server that recorded this serves contract ' || k.version || ', SHA-256 ' || k.hash || '.' FROM api_contract k WHERE k.tenant_id = NEW.tenant_id AND k.hash = NEW.contract_hash;
  INSERT INTO release_evidence (id, tenant_id, release_id, kind, outcome, note)
    SELECT gen_random_uuid(), NEW.tenant_id, NEW.id, 'database', 'recorded', count(*) || ' database changes were applied. The last is ' || coalesce(max(m.name COLLATE "C"), 'none') || '.' FROM applied_migrations() m;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION record_platform_evidence() FROM PUBLIC;
CREATE TRIGGER platform_evidence AFTER INSERT ON release FOR EACH ROW EXECUTE FUNCTION record_platform_evidence();
REVOKE ALL ON FUNCTION skip_platform_evidence() FROM PUBLIC;

-- The order of releases and of decisions is a number that only goes up. A clock can step back, and then an older approval would count as the latest.
ALTER TABLE release ADD COLUMN seq bigint, ADD COLUMN decision_seq bigint;
UPDATE release r SET seq = x.n FROM (SELECT id, row_number() OVER (ORDER BY created_at, id) AS n FROM release) x WHERE x.id = r.id;
ALTER TABLE release ALTER COLUMN seq SET NOT NULL, ALTER COLUMN seq ADD GENERATED ALWAYS AS IDENTITY;
SELECT setval(pg_get_serial_sequence('release', 'seq'), (SELECT count(*) + 1 FROM release));
-- For decisions already made, a release comes after the one it was compared with, whatever the clock said. The clock decides only between the rest.
WITH RECURSIVE chain AS (SELECT id, 0 AS depth FROM release WHERE baseline_id IS NULL UNION ALL SELECT r.id, c.depth + 1 FROM release r JOIN chain c ON r.baseline_id = c.id)
  UPDATE release r SET decision_seq = x.n FROM (SELECT id, row_number() OVER (ORDER BY depth, decided_at, id) AS n FROM chain JOIN release USING (id) WHERE status <> 'proposed') x WHERE x.id = r.id;
ALTER TABLE release ADD CHECK ((decision_seq IS NULL) = (status = 'proposed'));
CREATE SEQUENCE release_decision_seq;
SELECT setval('release_decision_seq', (SELECT count(*) + 1 FROM release));
-- Set here and not by the API, so it is also set for the version before this one. The API decides one release at a time, so the numbers follow the decisions.
CREATE FUNCTION number_decision() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$ BEGIN NEW.decision_seq := nextval('release_decision_seq'); RETURN NEW; END $$;
REVOKE ALL ON FUNCTION number_decision() FROM PUBLIC;
CREATE TRIGGER decision_number BEFORE INSERT OR UPDATE OF status ON release FOR EACH ROW WHEN (NEW.status <> 'proposed') EXECUTE FUNCTION number_decision();
