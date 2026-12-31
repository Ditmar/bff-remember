-- Who can see each memory of a household or an organization. Those saved until
-- now are for everyone in their space, which for a personal one is its person.

-- AlterTable
ALTER TABLE "memories" ADD COLUMN "visibility" TEXT NOT NULL DEFAULT 'space',
ADD COLUMN "shared_until" TIMESTAMPTZ(3),
ADD CONSTRAINT "memories_visibility_check" CHECK ("visibility" IN ('space', 'selected', 'private'));

-- CreateTable
CREATE TABLE "memory_shares" (
    "memory_id" UUID NOT NULL,
    "space_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,

    CONSTRAINT "memory_shares_pkey" PRIMARY KEY ("memory_id","user_id")
);

-- CreateIndex
CREATE INDEX "memory_shares_space_id_user_id_idx" ON "memory_shares"("space_id", "user_id");

-- AddForeignKey
ALTER TABLE "memory_shares" ADD CONSTRAINT "memory_shares_memory_id_fkey" FOREIGN KEY ("memory_id") REFERENCES "memories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Only with members, and it ends when they leave: coming back does not give it back.
-- AddForeignKey
ALTER TABLE "memory_shares" ADD CONSTRAINT "memory_shares_space_id_user_id_fkey" FOREIGN KEY ("space_id", "user_id") REFERENCES "memberships"("space_id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- With the emailVerification flag off, whoever writes an email gets into its
-- account if nobody proved to own it: such an account shares nothing.
CREATE OR REPLACE FUNCTION "keep_personal_space_personal"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."user_id" = NEW."space_id" THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM "spaces" WHERE "id" = NEW."space_id" AND "kind" = 'personal') THEN
    RAISE EXCEPTION 'A personal space cannot be shared' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "users" WHERE "id" = NEW."user_id" AND "email_verified_at" IS NOT NULL) THEN
    RAISE EXCEPTION 'Sharing needs a verified email' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- A household is never left without an owner. In an organization nobody becomes
-- one by chance: the API does not let the last one go.
CREATE OR REPLACE FUNCTION "delete_empty_space"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "spaces" s
  WHERE s."id" = OLD."space_id" AND NOT EXISTS (SELECT 1 FROM "memberships" m WHERE m."space_id" = OLD."space_id");
  IF OLD."role" = 'owner' THEN
    UPDATE "memberships" SET "role" = 'owner'
    WHERE "space_id" = OLD."space_id"
      AND EXISTS (SELECT 1 FROM "spaces" WHERE "id" = OLD."space_id" AND "kind" = 'household')
      AND NOT EXISTS (SELECT 1 FROM "memberships" WHERE "space_id" = OLD."space_id" AND "role" = 'owner')
      AND "user_id" = (
        SELECT "user_id" FROM "memberships" WHERE "space_id" = OLD."space_id"
        ORDER BY "role" = 'admin' DESC, "role" = 'member' DESC, "created_at", "user_id" LIMIT 1
      );
  END IF;
  RETURN OLD;
END;
$$;
