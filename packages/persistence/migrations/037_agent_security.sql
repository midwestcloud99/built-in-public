-- AI agent security at the model gateway: rules that inspect every text on its way to a model, and decoys that no task has a reason to touch.
-- A rule without a row here is on. The gateway refuses the request before any provider sees it, and the refusal is a model_call and a policy decision like every other.
CREATE TABLE inspection_rule (
  tenant_id uuid NOT NULL REFERENCES organization, rule text NOT NULL CHECK (rule IN ('honey_token','secret_in_prompt','instruction_in_content')), enabled boolean NOT NULL,
  set_by uuid NOT NULL, set_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (tenant_id, rule),
  FOREIGN KEY (tenant_id, set_by) REFERENCES membership (tenant_id, user_id));
-- The marker is the decoy itself: a string that is planted somewhere and means nothing. It is not a secret, and it opens nothing.
CREATE TABLE honey_token (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES organization, kind text NOT NULL CHECK (kind IN ('api_key','record','sentence')),
  label text NOT NULL CHECK (length(label) BETWEEN 3 AND 120), marker text NOT NULL CHECK (length(marker) BETWEEN 12 AND 200), planted_in text NOT NULL CHECK (length(planted_in) BETWEEN 3 AND 200),
  planted_by uuid NOT NULL, planted_at timestamptz NOT NULL DEFAULT now(), retired_by uuid, retired_at timestamptz,
  touched int NOT NULL DEFAULT 0 CHECK (touched >= 0), last_touched_at timestamptz,
  UNIQUE (tenant_id, marker), CHECK ((retired_by IS NULL) = (retired_at IS NULL)), CHECK ((touched = 0) = (last_touched_at IS NULL)),
  FOREIGN KEY (tenant_id, planted_by) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, retired_by) REFERENCES membership (tenant_id, user_id));

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['inspection_rule','honey_token'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant())', t);
  END LOOP; END $$;
GRANT SELECT ON inspection_rule, honey_token TO platform_api, platform_worker;
GRANT INSERT ON inspection_rule, honey_token TO platform_api;
GRANT UPDATE (enabled, set_by, set_at) ON inspection_rule TO platform_api;
GRANT UPDATE (retired_by, retired_at) ON honey_token TO platform_api;
-- The worker only counts a touch. It cannot plant, change or retire a decoy.
GRANT UPDATE (touched, last_touched_at) ON honey_token TO platform_worker;
