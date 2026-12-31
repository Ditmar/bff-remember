-- Undoes the migration of the same name, before the one of facts. The record of
-- what the AI cost and the aliases are lost; no memory is.
BEGIN;
DROP TABLE IF EXISTS "aliases", "ai_calls";
ALTER TABLE "memory_facts" DROP COLUMN IF EXISTS "read_value", DROP COLUMN IF EXISTS "data";
COMMIT;
