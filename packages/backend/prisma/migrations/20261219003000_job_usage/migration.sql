-- Preserve accounting records even if a conversation is deleted.
ALTER TABLE "ai_usage" ADD COLUMN "job_id" TEXT;
CREATE INDEX "ai_usage_job_id_idx" ON "ai_usage" ("job_id");
CREATE INDEX "ai_jobs_user_id_created_at_idx" ON "ai_jobs" ("user_id", "created_at" DESC);
