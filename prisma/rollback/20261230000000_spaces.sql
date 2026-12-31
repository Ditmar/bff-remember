-- Undoes the migration of the same name. It is seldom needed: a server from
-- before spaces works with them in the database. No memory is lost, but those of
-- households and organizations go back to being seen only by who wrote them.
--
-- Run it by hand, with a backup, and then:
--   npx prisma migrate resolve --rolled-back 20261230000000_spaces
BEGIN;
DROP TRIGGER IF EXISTS "memories_use_personal_space" ON "memories";
DROP TRIGGER IF EXISTS "users_create_personal_space" ON "users";
ALTER TABLE "memories" DROP COLUMN IF EXISTS "space_id";
DROP TABLE IF EXISTS "invitations", "memberships", "spaces";
DROP FUNCTION IF EXISTS "use_personal_space"(), "create_personal_space"(), "keep_personal_space_personal"(), "delete_empty_space"();
COMMIT;
