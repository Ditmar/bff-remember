-- Dates without a time. Every to-do saved until now had one, and keeps it.
ALTER TABLE "memories" ADD COLUMN "due_has_time" BOOLEAN NOT NULL DEFAULT true;

-- The items of the list of a memory. The app makes their ids, so the key has the
-- memory too: nobody can clash with an item of someone else, or learn that it exists.
-- CreateTable
CREATE TABLE "checklist_items" (
    "memory_id" UUID NOT NULL,
    "id" UUID NOT NULL,
    "text" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "completed_at" TIMESTAMPTZ(3),

    CONSTRAINT "checklist_items_pkey" PRIMARY KEY ("memory_id","id")
);

-- AddForeignKey
ALTER TABLE "checklist_items" ADD CONSTRAINT "checklist_items_memory_id_fkey" FOREIGN KEY ("memory_id") REFERENCES "memories"("id") ON DELETE CASCADE ON UPDATE CASCADE;
