-- Runs name their task and input, and the first tables get stricter checks.

-- A run names its task and input, so modules can add work without a second queue.
ALTER TABLE run ADD COLUMN task text NOT NULL DEFAULT 'case_intake',
  ADD COLUMN input jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(input) = 'object');
ALTER TABLE effect_receipt ADD CHECK (kind ~ '^[a-z][a-z0-9_]{2,59}$'), ADD CHECK (jsonb_typeof(result) = 'object');

-- People are visible only inside an organization they belong to.
ALTER TABLE app_user ENABLE ROW LEVEL SECURITY;
CREATE POLICY member_scope ON app_user USING (EXISTS (SELECT 1 FROM membership m WHERE m.user_id = app_user.id AND m.tenant_id = current_tenant()));

-- The API can start and end a session but cannot list, extend or restore one.
REVOKE ALL ON session FROM platform_api;
REVOKE ALL (token_hash, revoked_at) ON session FROM platform_api;
CREATE FUNCTION start_session(p_hash text, p_user uuid, p_hours int) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO session (token_hash, user_id, expires_at) VALUES (p_hash, p_user, now() + p_hours * interval '1 hour') $$;
CREATE FUNCTION end_session(p_hash text) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE session SET revoked_at = now() WHERE token_hash = p_hash AND revoked_at IS NULL $$;
REVOKE ALL ON FUNCTION start_session(text, uuid, int), end_session(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION start_session(text, uuid, int), end_session(text) TO platform_api;

-- Suspension ends existing sessions for good. Reinstatement requires a new sign-in.
CREATE FUNCTION end_sessions_on_suspension() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  BEGIN
    IF TG_TABLE_NAME = 'membership' THEN UPDATE session SET revoked_at = now() WHERE user_id = NEW.user_id AND revoked_at IS NULL;
    ELSE UPDATE session SET revoked_at = now() WHERE user_id = NEW.id AND revoked_at IS NULL; END IF;
    RETURN NULL;
  END $$;
REVOKE ALL ON FUNCTION end_sessions_on_suspension() FROM PUBLIC;
CREATE TRIGGER membership_suspended AFTER UPDATE OF status ON membership FOR EACH ROW WHEN (NEW.status <> 'active') EXECUTE FUNCTION end_sessions_on_suspension();
CREATE TRIGGER user_suspended AFTER UPDATE OF status ON app_user FOR EACH ROW WHEN (NEW.status <> 'active') EXECUTE FUNCTION end_sessions_on_suspension();
