-- outside_call holds the full text sent to a model and its full answer. Only the worker uses it, so the API's account can no longer read it, whatever the API's code does.
REVOKE SELECT ON outside_call FROM platform_api;
