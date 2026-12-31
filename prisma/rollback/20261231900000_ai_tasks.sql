-- Undoes the migration of the same name. What each call cost stays; to which task it belonged is lost.
BEGIN;
DROP INDEX IF EXISTS "ai_calls_task_id_idx";
ALTER TABLE "ai_calls" DROP COLUMN "step", DROP COLUMN "task_id";
COMMIT;
