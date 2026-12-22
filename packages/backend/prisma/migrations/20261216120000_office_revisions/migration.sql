CREATE TABLE office_revisions (
  id TEXT PRIMARY KEY,
  attachment_id TEXT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE ON UPDATE CASCADE,
  document_key TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX office_revisions_document_key_key ON office_revisions(document_key);
CREATE INDEX office_revisions_attachment_id_created_at_idx ON office_revisions(attachment_id,created_at);
