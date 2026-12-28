-- A sign-in that was in progress during a suspension must not leave a usable session.
-- The share lock makes it wait for a suspension being saved, then check the result.
CREATE OR REPLACE FUNCTION start_session(p_hash text, p_user uuid, p_hours int) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO session (token_hash, user_id, expires_at)
  SELECT p_hash, a.id, now() + p_hours * interval '1 hour' FROM (
    SELECT u.id FROM app_user u JOIN membership m ON m.user_id = u.id
    WHERE u.id = p_user AND u.status = 'active' AND m.status = 'active' FOR SHARE OF u, m) a $$;
