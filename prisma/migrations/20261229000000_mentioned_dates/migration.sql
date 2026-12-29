-- The date that the words of a memory mention, only to find it. It is neither a
-- to-do nor a reminder. Memories saved until now don't have it.
ALTER TABLE "memories" ADD COLUMN "mentioned_at" TIMESTAMPTZ(3),
ADD COLUMN "mentioned_has_time" BOOLEAN NOT NULL DEFAULT true;
