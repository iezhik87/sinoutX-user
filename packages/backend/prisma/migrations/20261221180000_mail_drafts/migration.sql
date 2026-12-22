ALTER TABLE "mail_accounts" ADD COLUMN "can_send" BOOLEAN NOT NULL DEFAULT false;
UPDATE "mail_accounts" SET "can_send" = true WHERE provider = 'imap';

CREATE TABLE "mail_drafts" (
  "id" TEXT PRIMARY KEY,
  "account_id" TEXT NOT NULL REFERENCES "mail_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "payload" TEXT NOT NULL,
  "preview" TEXT NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "locked" BOOLEAN NOT NULL DEFAULT false,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "mail_drafts_account_id_updated_at_idx" ON "mail_drafts" ("account_id","updated_at");
