-- Undoes the migration of the same name, before the one of notifications. The names
-- of the members and the data that people wrote by hand are lost; no memory is.
BEGIN;
DELETE FROM "memory_facts" WHERE "source" = 'person';
ALTER TABLE "memory_facts" DROP CONSTRAINT "memory_facts_source_check",
ADD CONSTRAINT "memory_facts_source_check" CHECK ("source" IN ('text', 'photo', 'document', 'audio'));
ALTER TABLE "memberships" DROP COLUMN "name";
COMMIT;
