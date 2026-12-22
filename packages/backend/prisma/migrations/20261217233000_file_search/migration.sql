CREATE TABLE "file_search_text" (
  "attachment_id" TEXT PRIMARY KEY REFERENCES "attachments"("id") ON UPDATE CASCADE ON DELETE CASCADE,
  "storage_path" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "indexed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
