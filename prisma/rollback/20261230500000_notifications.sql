-- Undoes the migration of the same name, before the one of documents. The phones
-- register again when the app opens; no memory is lost.
BEGIN;
DROP TABLE IF EXISTS "deliveries", "notifications", "devices";
COMMIT;
