-- Undoes the migration of the same name. The conversations with the assistant are lost; no memory is.
BEGIN;
DROP TRIGGER IF EXISTS memories_erase_chat ON "memories";
DROP FUNCTION IF EXISTS erase_chat_about_memory();
DROP TRIGGER IF EXISTS memberships_forget_chat ON "memberships";
DROP FUNCTION IF EXISTS forget_chat_of_member();
DROP TABLE IF EXISTS "chat_references", "chat_messages", "conversations";
DELETE FROM "jobs" WHERE "kind" = 'forget_chat';
COMMIT;
