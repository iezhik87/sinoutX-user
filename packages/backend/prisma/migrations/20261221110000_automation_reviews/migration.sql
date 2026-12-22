CREATE TABLE automation_reviews (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL REFERENCES automation_rules(id) ON UPDATE CASCADE ON DELETE CASCADE,
  page_id TEXT REFERENCES pages(id) ON UPDATE CASCADE ON DELETE CASCADE,
  attachment_id TEXT REFERENCES attachments(id) ON UPDATE CASCADE ON DELETE CASCADE,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_at TIMESTAMP(3),
  CHECK (num_nonnulls(page_id, attachment_id) = 1),
  UNIQUE (rule_id, page_id),
  UNIQUE (rule_id, attachment_id)
);
CREATE INDEX automation_reviews_page_id_idx ON automation_reviews(page_id);
CREATE INDEX automation_reviews_attachment_id_idx ON automation_reviews(attachment_id);

-- Rotate the review token inside the write transaction, including ONLYOFFICE
-- callbacks and collaborative edits that do not go through the HTTP editor.
CREATE FUNCTION queue_material_review() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  event_name text;
  target_page text;
  target_file text;
BEGIN
  IF TG_TABLE_NAME = 'pages' THEN
    IF NEW.project_id = OLD.project_id AND NEW.is_deleted = OLD.is_deleted
       AND NEW.is_memory = OLD.is_memory AND NEW.type = OLD.type
       AND NEW.content IS NOT DISTINCT FROM OLD.content THEN RETURN NEW; END IF;
    DELETE FROM automation_reviews WHERE page_id = NEW.id;
    IF NEW.project_id <> OLD.project_id OR NEW.is_deleted OR NEW.is_memory
       OR NEW.type <> 'PAGE' OR NEW.content IS NOT DISTINCT FROM OLD.content THEN RETURN NEW; END IF;
    target_page := NEW.id;
    event_name := 'page_updated';
  ELSE
    IF TG_OP = 'UPDATE' THEN
      IF NEW.project_id IS NOT DISTINCT FROM OLD.project_id AND NEW.storage_path = OLD.storage_path
         AND NEW.workspace_id = OLD.workspace_id THEN RETURN NEW; END IF;
      DELETE FROM automation_reviews WHERE attachment_id = NEW.id;
      IF NEW.project_id IS DISTINCT FROM OLD.project_id OR NEW.storage_path = OLD.storage_path THEN RETURN NEW; END IF;
      event_name := 'file_updated';
    ELSE
      event_name := 'file_added';
    END IF;
    IF NEW.project_id IS NULL OR NOT EXISTS (
      SELECT FROM projects WHERE id = NEW.project_id AND workspace_id = NEW.workspace_id
    ) THEN RETURN NEW; END IF;
    target_file := NEW.id;
  END IF;

  INSERT INTO automation_reviews(id, rule_id, page_id, attachment_id)
  SELECT gen_random_uuid()::text, r.id, target_page, target_file
  FROM automation_rules r JOIN projects p ON p.id = r.project_id
  WHERE p.id = NEW.project_id AND p.status = 'ACTIVE' AND p.trashed_at IS NULL
    AND r.enabled AND r.trigger = event_name AND r.action = 'request_review'
  ORDER BY r.created_at, r.id LIMIT 20 FOR SHARE OF r;
  RETURN NEW;
END $$;

CREATE TRIGGER page_review AFTER UPDATE OF content, project_id, is_deleted, is_memory, type
  ON pages FOR EACH ROW EXECUTE FUNCTION queue_material_review();
CREATE TRIGGER file_review AFTER INSERT OR UPDATE OF storage_path, project_id, workspace_id
  ON attachments FOR EACH ROW EXECUTE FUNCTION queue_material_review();

CREATE FUNCTION clear_material_reviews() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM automation_reviews WHERE rule_id = NEW.id;
  RETURN NEW;
END $$;
CREATE TRIGGER reset_reviews AFTER UPDATE ON automation_rules FOR EACH ROW
  WHEN (NOT NEW.enabled OR OLD.trigger <> NEW.trigger OR OLD.action <> NEW.action)
  EXECUTE FUNCTION clear_material_reviews();
