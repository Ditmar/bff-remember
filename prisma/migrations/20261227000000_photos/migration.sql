-- Photos of memories. The files are in the storage (Cloudflare R2 or any S3); this is who owns them.

-- CreateTable
CREATE TABLE "photos" (
    "id" UUID NOT NULL,
    "memory_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "photos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "photo_deletions" (
    "key" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "photo_deletions_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "photos_key_key" ON "photos"("key");

-- CreateIndex
CREATE INDEX "photos_memory_id_created_at_idx" ON "photos"("memory_id", "created_at");

-- CreateIndex
CREATE INDEX "photo_deletions_next_attempt_at_idx" ON "photo_deletions"("next_attempt_at");

-- AddForeignKey
ALTER TABLE "photos" ADD CONSTRAINT "photos_memory_id_fkey" FOREIGN KEY ("memory_id") REFERENCES "memories"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Every deleted photo queues its file for deletion, also when it goes with its
-- memory or its account, in the same transaction. The API then deletes the files
-- (src/application/photo-cleaner.ts), and retries if the storage is down.
CREATE FUNCTION "queue_photo_deletion"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "photo_deletions" ("key") VALUES (OLD."key") ON CONFLICT DO NOTHING;
  RETURN OLD;
END;
$$;

CREATE TRIGGER "photos_queue_deletion"
AFTER DELETE ON "photos"
FOR EACH ROW EXECUTE FUNCTION "queue_photo_deletion"();
