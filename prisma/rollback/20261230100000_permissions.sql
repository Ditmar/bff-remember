-- Undoes the migration of the same name, before the one of spaces. Careful:
-- without it, the private memories of a household are for everyone in it. Undo
-- the spaces too, or delete those memories before.
--
-- Run it by hand, with a backup, and then:
--   npx prisma migrate resolve --rolled-back 20261230100000_permissions
BEGIN;
DROP TABLE IF EXISTS "memory_shares";
ALTER TABLE "memories" DROP COLUMN IF EXISTS "shared_until", DROP COLUMN IF EXISTS "visibility";
COMMIT;
