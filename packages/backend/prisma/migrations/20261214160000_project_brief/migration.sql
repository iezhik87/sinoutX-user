CREATE TABLE "project_briefs" (
  "project_id" TEXT NOT NULL PRIMARY KEY REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "goal" TEXT NOT NULL,
  "stage" TEXT NOT NULL,
  "blocker" TEXT NOT NULL,
  "next_step" TEXT NOT NULL,
  "task_id" TEXT,
  "page_id" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updated_at" TIMESTAMP(3) NOT NULL
);

CREATE TABLE "project_decisions" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "project_id" TEXT NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "text" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "page_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "archived_at" TIMESTAMP(3)
);
CREATE INDEX "project_decisions_project_id_created_at_idx" ON "project_decisions"("project_id", "created_at");
