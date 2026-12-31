-- Undoes the migration of the same name, before the one of permissions. The
-- facts and the work in the queue are lost; no memory is.
BEGIN;
DROP TABLE IF EXISTS "jobs", "memory_facts";
DROP INDEX IF EXISTS "memories_user_id_source_source_id_key";
ALTER TABLE "memories" DROP COLUMN IF EXISTS "source_id", DROP COLUMN IF EXISTS "source";
COMMIT;
