-- AlterTable
ALTER TABLE "memory_facts" ADD COLUMN "data" JSONB,
ADD COLUMN "read_value" TEXT;

-- What each call to an AI cost. It has no words of people.

-- CreateTable
CREATE TABLE "ai_calls" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID,
    "purpose" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'started',
    "input_tokens" INTEGER,
    "cached_tokens" INTEGER,
    "output_tokens" INTEGER,
    "cost_usd" DECIMAL(12,8) NOT NULL,
    "duration_ms" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ai_calls_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ai_calls_status_check" CHECK ("status" IN ('started', 'done', 'failed'))
);

-- CreateIndex
CREATE INDEX "ai_calls_created_at_idx" ON "ai_calls"("created_at");

-- CreateIndex
CREATE INDEX "ai_calls_user_id_idx" ON "ai_calls"("user_id");

-- AddForeignKey
ALTER TABLE "ai_calls" ADD CONSTRAINT "ai_calls_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Other names that someone uses for a person or a thing. Only they see them.

-- CreateTable
CREATE TABLE "aliases" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "space_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "alias" TEXT NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "aliases_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "aliases_kind_check" CHECK ("kind" IN ('person', 'thing'))
);

-- CreateIndex
CREATE UNIQUE INDEX "aliases_user_id_space_id_kind_alias_key" ON "aliases"("user_id", "space_id", "kind", "alias");

-- AddForeignKey: they go with the person, with the space, and when the person leaves it.
ALTER TABLE "aliases" ADD CONSTRAINT "aliases_space_id_user_id_fkey" FOREIGN KEY ("space_id", "user_id") REFERENCES "memberships"("space_id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;
