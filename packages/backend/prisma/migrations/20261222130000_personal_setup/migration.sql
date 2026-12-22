-- Only newly registered solo owners opt in. Upgrades must not open setup.
ALTER TABLE "users" ADD COLUMN "setup_step" INTEGER NOT NULL DEFAULT 0;
