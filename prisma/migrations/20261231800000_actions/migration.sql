-- CreateTable
CREATE TABLE "actions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "space_id" UUID NOT NULL,
    "tool" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "args" JSONB,
    "proposal" JSONB,
    "version" TIMESTAMPTZ(3),
    "status" TEXT NOT NULL,
    "needs_confirmation" BOOLEAN NOT NULL,
    "error" TEXT,
    "memory_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "confirmed_at" TIMESTAMPTZ(3),
    "claimed_until" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "actions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "actions_user_id_created_at_idx" ON "actions"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "actions_space_id_idx" ON "actions"("space_id");

-- CreateIndex
CREATE UNIQUE INDEX "actions_user_id_key_key" ON "actions"("user_id", "key");

-- AddForeignKey
ALTER TABLE "actions" ADD CONSTRAINT "actions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "actions" ADD CONSTRAINT "actions_space_id_fkey" FOREIGN KEY ("space_id") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

