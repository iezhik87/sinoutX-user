ALTER TABLE tasks ADD COLUMN recurrence_excluded TIMESTAMP(3)[] NOT NULL DEFAULT ARRAY[]::timestamp[];
ALTER TABLE calendar_events ADD COLUMN recurrence_excluded TIMESTAMP(3)[] NOT NULL DEFAULT ARRAY[]::timestamp[];
