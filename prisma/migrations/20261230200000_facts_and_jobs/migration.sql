-- Where a memory comes from, so that the same message never makes two.

-- AlterTable
ALTER TABLE "memories" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'app',
ADD COLUMN "source_id" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "memories_user_id_source_source_id_key" ON "memories"("user_id", "source", "source_id");

-- What is known of a memory besides its words, each with where it was read. The
-- words are never changed.

-- CreateTable
CREATE TABLE "memory_facts" (
    "id" UUID NOT NULL,
    "memory_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "confidence" REAL,
    "source" TEXT NOT NULL,
    "source_id" UUID,
    "page" INTEGER,
    "quote" TEXT,
    "extractor" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "resolved_by" UUID,
    "resolved_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "memory_facts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "memory_facts_status_check" CHECK ("status" IN ('extracted', 'inferred', 'confirmed', 'rejected')),
    CONSTRAINT "memory_facts_source_check" CHECK ("source" IN ('text', 'photo', 'document', 'audio'))
);

-- CreateIndex
CREATE INDEX "memory_facts_memory_id_idx" ON "memory_facts"("memory_id");

-- AddForeignKey
ALTER TABLE "memory_facts" ADD CONSTRAINT "memory_facts_memory_id_fkey" FOREIGN KEY ("memory_id") REFERENCES "memories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memory_facts" ADD CONSTRAINT "memory_facts_resolved_by_fkey" FOREIGN KEY ("resolved_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Work for later, written together with what causes it. It has ids, never
-- the words of people.

-- CreateTable
CREATE TABLE "jobs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "kind" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "user_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "run_at" TIMESTAMPTZ(3) NOT NULL,
    "failed_at" TIMESTAMPTZ(3),
    "error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "jobs_kind_key_key" ON "jobs"("kind", "key");

-- CreateIndex
CREATE INDEX "jobs_run_at_idx" ON "jobs"("run_at") WHERE "failed_at" IS NULL;

-- AddForeignKey
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
