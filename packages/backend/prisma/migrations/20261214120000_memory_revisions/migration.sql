CREATE TABLE "memory_revisions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "record_id" TEXT NOT NULL REFERENCES "collection_records"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "text" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "memory_revisions_record_id_created_at_idx" ON "memory_revisions"("record_id", "created_at");
