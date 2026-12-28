-- Parties: customers, suppliers or members as several source systems hold them, in three layers (modules/data/parties.ts).
-- Bronze is every row exactly as it arrived. Silver is the cleaned row, and points to its bronze row. Gold is one record for each real party, and every silver row points to its gold record.
-- So a gold record can be followed back to the rows and files it was made from, and a row forward to its record.

-- One upload from one source system, with the text exactly as received.
CREATE TABLE party_batch (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES organization, source text NOT NULL CHECK (source ~ '^[a-z][a-z0-9-]{1,23}$'), file_name text NOT NULL, content text NOT NULL,
  file_hash text NOT NULL CHECK (file_hash = encode(sha256(convert_to(content, 'UTF8')), 'hex')), columns text[] NOT NULL, file_rows int NOT NULL CHECK (file_rows > 0),
  imported_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, imported_by) REFERENCES membership (tenant_id, user_id));
CREATE INDEX ON party_batch (tenant_id, source, created_at DESC);

-- A record that was merged into another keeps its row and says where it went.
CREATE TABLE party_gold (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES organization, classification text NOT NULL CHECK (classification IN ('internal','restricted')), merged_into uuid,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (tenant_id, id), CHECK (merged_into <> id), FOREIGN KEY (tenant_id, merged_into) REFERENCES party_gold (tenant_id, id));

-- Every row of every file has exactly one outcome. `raw` is the row's values as received, in the order of the file's columns.
CREATE TABLE party_bronze (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, batch_id uuid NOT NULL, row_number int NOT NULL, raw jsonb NOT NULL CHECK (jsonb_typeof(raw) = 'array'),
  outcome text NOT NULL CHECK (outcome IN ('accepted','duplicate','quarantined')), reason text, duplicate_of uuid,
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, batch_id, row_number), CHECK ((outcome = 'quarantined') = (reason IS NOT NULL)), CHECK ((outcome = 'duplicate') = (duplicate_of IS NOT NULL)),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES party_batch (tenant_id, id));

-- `name_key` is the name as it is compared: lower case, without punctuation and legal forms. `seq` is the order of arrival.
CREATE TABLE party_silver (
  id uuid PRIMARY KEY, seq bigint GENERATED ALWAYS AS IDENTITY, tenant_id uuid NOT NULL, bronze_id uuid NOT NULL, source text NOT NULL, external_id text NOT NULL CHECK (length(external_id) BETWEEN 1 AND 60),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200), name_key text NOT NULL, email text CHECK (email = lower(btrim(email))), phone text CHECK (phone ~ '^[0-9]{7,15}$'), postcode text CHECK (postcode ~ '^[A-Z0-9]{2,10}$'),
  classification text NOT NULL CHECK (classification IN ('internal','restricted')), gold_id uuid NOT NULL,
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, bronze_id), UNIQUE (tenant_id, source, external_id),
  FOREIGN KEY (tenant_id, bronze_id) REFERENCES party_bronze (tenant_id, id), FOREIGN KEY (tenant_id, gold_id) REFERENCES party_gold (tenant_id, id));
CREATE INDEX ON party_silver (tenant_id, gold_id);
ALTER TABLE party_bronze ADD FOREIGN KEY (tenant_id, duplicate_of) REFERENCES party_silver (tenant_id, id);

-- Two rows that may be the same party, for a person to decide. The decider is never the person whose import raised the question.
-- A rejected pair stays here, so it is not asked again. `settled`: the two became one record by another merge before anyone decided.
CREATE TABLE party_match (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, left_silver uuid NOT NULL, right_silver uuid NOT NULL, score numeric(4,3) NOT NULL CHECK (score BETWEEN 0 AND 1), reasons jsonb NOT NULL,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','accepted','rejected','settled')), proposed_by uuid NOT NULL, decided_by uuid, decided_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, left_silver, right_silver), CHECK (left_silver <> right_silver), CHECK (decided_by <> proposed_by),
  CHECK ((status IN ('accepted','rejected')) = (decided_by IS NOT NULL)), CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
  FOREIGN KEY (tenant_id, left_silver) REFERENCES party_silver (tenant_id, id), FOREIGN KEY (tenant_id, right_silver) REFERENCES party_silver (tenant_id, id),
  FOREIGN KEY (tenant_id, proposed_by) REFERENCES membership (tenant_id, user_id), FOREIGN KEY (tenant_id, decided_by) REFERENCES membership (tenant_id, user_id));
CREATE INDEX ON party_match (tenant_id, status);

-- Why two rows are in one record: the rule that fired and its score. `silver_id` is the row that arrived later, `other_silver_id` the one it was found equal to.
CREATE TABLE party_merge (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, silver_id uuid NOT NULL, other_silver_id uuid NOT NULL,
  rule text NOT NULL CHECK (rule IN ('exact_email','exact_phone','name_postcode','accepted')), score numeric(4,3) NOT NULL CHECK (score BETWEEN 0 AND 1), match_id uuid, created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((rule = 'accepted') = (match_id IS NOT NULL)), CHECK (silver_id <> other_silver_id),
  FOREIGN KEY (tenant_id, silver_id) REFERENCES party_silver (tenant_id, id), FOREIGN KEY (tenant_id, other_silver_id) REFERENCES party_silver (tenant_id, id),
  FOREIGN KEY (tenant_id, match_id) REFERENCES party_match (tenant_id, id));
CREATE INDEX ON party_merge (tenant_id, silver_id);

-- A label only ever goes up: what was once called restricted stays restricted, in silver and in gold.
CREATE FUNCTION keep_party_restricted() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF OLD.classification = 'restricted' AND NEW.classification <> 'restricted' THEN RAISE EXCEPTION 'A restricted party record stays restricted'; END IF;
  RETURN NEW; END $$;
CREATE TRIGGER keep_restricted BEFORE UPDATE ON party_silver FOR EACH ROW EXECUTE FUNCTION keep_party_restricted();
CREATE TRIGGER keep_restricted BEFORE UPDATE ON party_gold FOR EACH ROW EXECUTE FUNCTION keep_party_restricted();

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['party_batch','party_gold','party_bronze','party_silver','party_match','party_merge'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant())', t);
  END LOOP; END $$;

-- Rows are added and never removed. What may change afterwards: which record a row belongs to, a label going up, where a merged record went, and the decision on a question.
GRANT SELECT, INSERT ON party_batch, party_gold, party_bronze, party_silver, party_match, party_merge TO platform_api;
GRANT UPDATE (gold_id, classification) ON party_silver TO platform_api;
GRANT UPDATE (classification, merged_into) ON party_gold TO platform_api;
GRANT UPDATE (status, decided_by, decided_at) ON party_match TO platform_api;
-- The worker gets nothing: no task reads or writes parties.
