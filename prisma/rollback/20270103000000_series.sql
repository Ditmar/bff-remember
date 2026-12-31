-- Undoes the migration of the same name. Each series is left as a to-do with only its next date.
BEGIN;
ALTER TABLE "memories" DROP COLUMN "due_repeat";
COMMIT;
