-- Undoes the migration of the same name. What an AI was asked to write and is not done
-- yet is lost, and the record of who asked for what; no memory is.
BEGIN;
DROP TABLE IF EXISTS "actions";
DELETE FROM "jobs" WHERE "kind" = 'close_action';
COMMIT;
