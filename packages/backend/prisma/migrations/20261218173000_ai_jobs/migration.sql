CREATE TABLE "ai_jobs" (
  "id" TEXT PRIMARY KEY,
  "request_key" TEXT NOT NULL,
  "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "conversation_id" TEXT NOT NULL REFERENCES "ai_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "question_id" TEXT NOT NULL,
  "answer_id" TEXT NOT NULL UNIQUE,
  "language" TEXT NOT NULL,
  "context" JSONB NOT NULL,
  "telegram" BOOLEAN NOT NULL DEFAULT false,
  "status" TEXT NOT NULL DEFAULT 'queued',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lease" TEXT,
  "expires_at" TIMESTAMP(3),
  "cancel_requested" BOOLEAN NOT NULL DEFAULT false,
  "writing" BOOLEAN NOT NULL DEFAULT false,
  "steps" JSONB NOT NULL DEFAULT '[]',
  "checkpoint" JSONB NOT NULL DEFAULT '[]',
  "draft" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  UNIQUE ("user_id","request_key")
);
CREATE INDEX "ai_jobs_status_expires_at_created_at_idx" ON "ai_jobs"("status","expires_at","created_at");
CREATE INDEX "ai_jobs_conversation_id_status_idx" ON "ai_jobs"("conversation_id","status");
CREATE UNIQUE INDEX "ai_jobs_one_active" ON "ai_jobs" ("conversation_id") WHERE "status" IN ('queued','running');
