-- A schedule starts runs of one agent on waiting work, at an interval. Each run is started as the person who made the schedule,
-- under the policy of that moment: a schedule gives nobody a permission they do not have, and it pauses itself when a start is refused.
CREATE TABLE schedule (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES organization, initiative_id uuid NOT NULL REFERENCES initiative, agent_version_id uuid NOT NULL REFERENCES agent_version,
  every_minutes int NOT NULL CHECK (every_minutes BETWEEN 5 AND 1440), batch int NOT NULL CHECK (batch BETWEEN 1 AND 10),
  created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), enabled boolean NOT NULL DEFAULT true, next_at timestamptz NOT NULL DEFAULT now(),
  last_at timestamptz, last_started int, paused_reason text CHECK (length(paused_reason) BETWEEN 1 AND 100),
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, agent_version_id), FOREIGN KEY (tenant_id, created_by) REFERENCES membership (tenant_id, user_id));
CREATE TABLE schedule_run (schedule_id uuid NOT NULL REFERENCES schedule, run_id uuid PRIMARY KEY REFERENCES run, tenant_id uuid NOT NULL REFERENCES organization);
CREATE INDEX ON schedule_run (schedule_id);
ALTER TABLE schedule ENABLE ROW LEVEL SECURITY; ALTER TABLE schedule FORCE ROW LEVEL SECURITY;
ALTER TABLE schedule_run ENABLE ROW LEVEL SECURITY; ALTER TABLE schedule_run FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON schedule USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
CREATE POLICY tenant_scope ON schedule_run USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT, INSERT ON schedule, schedule_run TO platform_api;
GRANT UPDATE (enabled, next_at, last_at, last_started, paused_reason) ON schedule TO platform_api;
-- Which schedules are due, in every organization. It gives their place and nothing of their content; the work is then done inside that organization.
CREATE FUNCTION due_schedules() RETURNS TABLE (id uuid, tenant_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$ SELECT s.id, s.tenant_id FROM schedule s WHERE s.enabled AND s.next_at <= now() ORDER BY s.next_at LIMIT 50 $$;
REVOKE ALL ON FUNCTION due_schedules() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION due_schedules() TO platform_api;
