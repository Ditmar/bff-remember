-- Undoes the migration of the same name, before the one of AI and loans. The PDF
-- and audio are lost: deleting them first queues their files for deletion.
BEGIN;
DELETE FROM "documents";
DROP TRIGGER IF EXISTS "photos_forget" ON "photos";
DROP TABLE IF EXISTS "file_readings", "documents";
DROP FUNCTION IF EXISTS "forget_file"();
DROP INDEX IF EXISTS "memory_facts_source_id_idx";
COMMIT;
