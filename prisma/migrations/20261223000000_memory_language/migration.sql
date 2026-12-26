-- The language each memory is written in. Existing memories keep null and are
-- read in the server's default language, as before.
ALTER TABLE "memories" ADD COLUMN "language" TEXT;
