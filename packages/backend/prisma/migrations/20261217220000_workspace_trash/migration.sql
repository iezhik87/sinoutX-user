ALTER TABLE "projects" ADD COLUMN "trashed_at" TIMESTAMP(3), ADD COLUMN "previous_status" "ProjectStatus";
CREATE TABLE "deleted_files" (
  "id" TEXT PRIMARY KEY,
  "workspace_id" TEXT NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "filename" TEXT NOT NULL,
  "size" INTEGER NOT NULL,
  "bundle_id" TEXT,
  "bytes" BIGINT NOT NULL,
  "snapshot" JSONB NOT NULL,
  "deleted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "deleted_files_workspace_id_deleted_at_idx" ON "deleted_files"("workspace_id","deleted_at");
