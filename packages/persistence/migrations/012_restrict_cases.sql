-- Hides the text of saved cases that a later row says are restricted. It only tightens: nothing here can make a case internal again.
CREATE FUNCTION restrict_cases(p_references text[]) RETURNS SETOF uuid LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE service_case SET classification = 'restricted' WHERE tenant_id = current_tenant() AND reference = ANY(p_references) AND classification = 'internal' RETURNING id
$$;
REVOKE ALL ON FUNCTION restrict_cases(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION restrict_cases(text[]) TO platform_api;
