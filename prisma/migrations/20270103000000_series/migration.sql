-- To-dos that repeat on some days of the week: {"days", "until", "timeZone", "last"}. `due_at` is
-- always the next one, so what looks for dates works the same. Those saved until now don't repeat.
ALTER TABLE "memories" ADD COLUMN "due_repeat" JSONB;
