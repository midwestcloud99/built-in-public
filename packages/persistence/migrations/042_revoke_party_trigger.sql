-- The trigger function of migration 041 is called by the database only. No login may call it.
REVOKE ALL ON FUNCTION keep_party_restricted() FROM PUBLIC;
