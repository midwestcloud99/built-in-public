-- When the router chose the model, the request says so: the tier, and why. The worker may write this one column of its own attempt and nothing else of it.
ALTER TABLE model_call ADD COLUMN route text CHECK (length(route) BETWEEN 1 AND 200);
GRANT UPDATE (route) ON model_call TO platform_worker;
