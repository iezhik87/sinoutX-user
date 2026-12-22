ALTER TABLE "canvases" ADD COLUMN "project_id" TEXT;
ALTER TABLE "canvases" ADD CONSTRAINT "canvases_project_id_fkey"
  FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "canvases_project_id_idx" ON "canvases"("project_id");
