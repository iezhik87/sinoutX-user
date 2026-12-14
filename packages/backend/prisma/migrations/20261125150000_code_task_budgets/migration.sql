CREATE TABLE "code_budget_buckets" (
  "id" TEXT PRIMARY KEY, "user_id" TEXT NOT NULL, "kind" TEXT NOT NULL, "key" TEXT NOT NULL,
  "limit_micro_usd" INTEGER NOT NULL, "spent_micro_usd" INTEGER NOT NULL DEFAULT 0,
  "reserved_micro_usd" INTEGER NOT NULL DEFAULT 0, "starts_at" TIMESTAMP(3) NOT NULL, "ends_at" TIMESTAMP(3),
  CONSTRAINT "code_budget_bucket_amounts" CHECK ("limit_micro_usd" > 0 AND "spent_micro_usd" >= 0 AND "reserved_micro_usd" >= 0 AND "spent_micro_usd"::bigint + "reserved_micro_usd" <= "limit_micro_usd"),
  CONSTRAINT "code_budget_bucket_kind" CHECK ("kind" IN ('task','window','week'))
);
CREATE UNIQUE INDEX "code_budget_buckets_user_id_kind_key_key" ON "code_budget_buckets"("user_id","kind","key");
CREATE INDEX "code_budget_buckets_user_id_kind_ends_at_idx" ON "code_budget_buckets"("user_id","kind","ends_at");
CREATE TABLE "code_budget_reservations" (
  "id" TEXT PRIMARY KEY, "user_id" TEXT NOT NULL,
  "task_id" TEXT NOT NULL REFERENCES "code_budget_buckets"("id"),
  "window_id" TEXT NOT NULL REFERENCES "code_budget_buckets"("id"),
  "week_id" TEXT NOT NULL REFERENCES "code_budget_buckets"("id"),
  "state" TEXT NOT NULL DEFAULT 'reserved', "amount_micro_usd" INTEGER NOT NULL,
  "charged_micro_usd" INTEGER NOT NULL DEFAULT 0, "overrun_micro_usd" INTEGER NOT NULL DEFAULT 0,
  "margin" DOUBLE PRECISION NOT NULL, "prompt_price" DOUBLE PRECISION NOT NULL,
  "completion_price" DOUBLE PRECISION NOT NULL, "model" TEXT NOT NULL, "source" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "settled_at" TIMESTAMP(3),
  CONSTRAINT "code_budget_reservation_state" CHECK ("state" IN ('reserved','in_flight','uncertain','settled','released','overrun')),
  CONSTRAINT "code_budget_reservation_amounts" CHECK ("amount_micro_usd" > 0 AND "charged_micro_usd" >= 0 AND "charged_micro_usd" <= "amount_micro_usd" AND "overrun_micro_usd" >= 0)
);
CREATE INDEX "code_budget_reservations_user_id_state_idx" ON "code_budget_reservations"("user_id","state");
