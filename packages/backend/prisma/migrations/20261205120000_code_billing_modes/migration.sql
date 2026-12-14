ALTER TABLE "users"
  ADD COLUMN "code_billing_mode" TEXT,
  ADD COLUMN "code_subscription_until" TIMESTAMP(3),
  ADD CONSTRAINT "users_code_billing_mode" CHECK ("code_billing_mode" IN ('paygo', 'subscription'));

ALTER TABLE "code_budget_reservations"
  ADD COLUMN "funding" TEXT NOT NULL DEFAULT 'wallet',
  ADD CONSTRAINT "code_budget_reservation_funding" CHECK ("funding" IN ('wallet', 'subscription'));
