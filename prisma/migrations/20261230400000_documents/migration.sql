-- PDF and audio of the memories. The files are in the same storage as the photos.

-- CreateTable
CREATE TABLE "documents" (
    "id" UUID NOT NULL,
    "memory_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT,
    "content_type" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "pages" INTEGER,
    "seconds" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "documents_key_key" ON "documents"("key");

-- CreateIndex
CREATE INDEX "documents_memory_id_created_at_idx" ON "documents"("memory_id", "created_at");

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_memory_id_fkey" FOREIGN KEY ("memory_id") REFERENCES "memories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- What was read in each photo or document, so that it is never paid for twice.

-- CreateTable
CREATE TABLE "file_readings" (
    "file_id" UUID NOT NULL,
    "memory_id" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "text" JSONB,
    "version" TEXT,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "file_readings_pkey" PRIMARY KEY ("file_id"),
    CONSTRAINT "file_readings_status_check" CHECK ("status" IN ('waiting', 'done', 'failed'))
);

-- CreateIndex
CREATE INDEX "file_readings_memory_id_idx" ON "file_readings"("memory_id");

-- AddForeignKey
ALTER TABLE "file_readings" ADD CONSTRAINT "file_readings_memory_id_fkey" FOREIGN KEY ("memory_id") REFERENCES "memories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TRIGGER "documents_queue_deletion"
AFTER DELETE ON "documents"
FOR EACH ROW EXECUTE FUNCTION "queue_photo_deletion"();

-- What was read in a file goes with it, except what a person confirmed.
CREATE FUNCTION "forget_file"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "file_readings" WHERE "file_id" = OLD."id";
  DELETE FROM "memory_facts" WHERE "source_id" = OLD."id" AND "status" <> 'confirmed';
  RETURN OLD;
END;
$$;

CREATE TRIGGER "photos_forget" AFTER DELETE ON "photos" FOR EACH ROW EXECUTE FUNCTION "forget_file"();
CREATE TRIGGER "documents_forget" AFTER DELETE ON "documents" FOR EACH ROW EXECUTE FUNCTION "forget_file"();

-- CreateIndex
CREATE INDEX "memory_facts_source_id_idx" ON "memory_facts"("source_id");
