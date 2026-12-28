-- What a portfolio view needs of each initiative: who answers for it, what it costs in money that is spent whatever happens, when the work is planned, and how many months after its end it is expected to have paid for itself.
-- All of it is an estimate by the proposer. Nothing here is measured, and none of it changes what a run may do.
ALTER TABLE initiative
  ADD COLUMN owner_id uuid,
  ADD COLUMN hard_cost_cents bigint CHECK (hard_cost_cents BETWEEN 0 AND 1000000000000),
  ADD COLUMN roi_months int CHECK (roi_months BETWEEN 1 AND 120),
  ADD COLUMN start_date date,
  ADD COLUMN target_date date,
  ADD CHECK (start_date IS NULL OR target_date IS NULL OR target_date >= start_date),
  ADD FOREIGN KEY (tenant_id, owner_id) REFERENCES membership (tenant_id, user_id);
-- Until now the proposer was the only person named, so they own what exists.
UPDATE initiative SET owner_id = created_by;
ALTER TABLE initiative ALTER COLUMN owner_id SET NOT NULL;
