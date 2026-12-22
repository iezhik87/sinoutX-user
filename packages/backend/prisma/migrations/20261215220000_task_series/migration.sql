ALTER TABLE "tasks" ADD COLUMN "recurrence_series_id" TEXT;
-- Seed each current series separately. Titles cannot establish historical lineage.
UPDATE "tasks" SET "recurrence_series_id" = id WHERE is_recurring AND NOT is_deleted;
CREATE INDEX "tasks_recurrence_series_id_idx" ON "tasks" ("recurrence_series_id");
CREATE UNIQUE INDEX "tasks_one_open_per_series" ON "tasks" ("recurrence_series_id")
  WHERE "recurrence_series_id" IS NOT NULL AND is_recurring AND NOT is_deleted AND status NOT IN ('DONE','CANCELLED');
