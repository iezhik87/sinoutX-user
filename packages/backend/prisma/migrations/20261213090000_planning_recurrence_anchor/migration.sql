ALTER TABLE "tasks" ADD COLUMN "recurrence_anchor_at" TIMESTAMP(3);
ALTER TABLE "calendar_events" ADD COLUMN "recurrence_anchor_at" TIMESTAMP(3);
ALTER TABLE "tasks" ADD COLUMN "time_zone" TEXT;
ALTER TABLE "calendar_events" ADD COLUMN "time_zone" TEXT;
