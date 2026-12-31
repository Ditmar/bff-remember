-- Undoes the migration of the same name. What was said stays; how far each message got, its buttons and in what order they arrived are lost.
BEGIN;
ALTER TABLE "customer_messages" DROP COLUMN "arrival", DROP COLUMN "buttons", DROP COLUMN "delivery";
COMMIT;
