-- Spaces: where memories are. Everyone has a personal one, with the same id as
-- the person, so that finding it needs no search and this can be repeated or
-- undone. Households and organizations have an id of their own.

-- CreateTable
CREATE TABLE "spaces" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "spaces_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "spaces_kind_check" CHECK ("kind" IN ('personal', 'household', 'organization')),
    -- The app writes the name of the personal one, in its language.
    CONSTRAINT "spaces_name_check" CHECK (("kind" = 'personal') = ("name" IS NULL))
);

-- CreateTable
CREATE TABLE "memberships" (
    "space_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "memberships_pkey" PRIMARY KEY ("space_id","user_id"),
    CONSTRAINT "memberships_role_check" CHECK ("role" IN ('owner', 'admin', 'manager', 'supervisor', 'member', 'seller', 'viewer'))
);

-- CreateTable
CREATE TABLE "invitations" (
    "id" UUID NOT NULL,
    "space_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "invited_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "invitations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "invitations_role_check" CHECK ("role" IN ('admin', 'manager', 'supervisor', 'member', 'seller', 'viewer'))
);

-- CreateIndex
CREATE INDEX "memberships_user_id_idx" ON "memberships"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "invitations_space_id_email_key" ON "invitations"("space_id", "email");

-- CreateIndex
CREATE INDEX "invitations_email_idx" ON "invitations"("email");

-- AddForeignKey
ALTER TABLE "spaces" ADD CONSTRAINT "spaces_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_space_id_fkey" FOREIGN KEY ("space_id") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_space_id_fkey" FOREIGN KEY ("space_id") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_invited_by_fkey" FOREIGN KEY ("invited_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "memories" ADD COLUMN "space_id" UUID;


-- The database does this, and not the API, so that a server from before this
-- migration still works while the new one is deployed, or if it has to come back.
CREATE FUNCTION "create_personal_space"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "spaces" ("id", "kind", "created_by") VALUES (NEW."id", 'personal', NEW."id") ON CONFLICT DO NOTHING;
  INSERT INTO "memberships" ("space_id", "user_id", "role") VALUES (NEW."id", NEW."id", 'owner') ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "users_create_personal_space"
AFTER INSERT ON "users"
FOR EACH ROW EXECUTE FUNCTION "create_personal_space"();

CREATE FUNCTION "use_personal_space"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW."space_id" := NEW."user_id";
  RETURN NEW;
END;
$$;

CREATE TRIGGER "memories_use_personal_space"
BEFORE INSERT ON "memories"
FOR EACH ROW WHEN (NEW."space_id" IS NULL) EXECUTE FUNCTION "use_personal_space"();

-- A personal space has only its person, whatever the API does.
CREATE FUNCTION "keep_personal_space_personal"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."user_id" <> NEW."space_id" AND EXISTS (SELECT 1 FROM "spaces" WHERE "id" = NEW."space_id" AND "kind" = 'personal') THEN
    RAISE EXCEPTION 'A personal space cannot be shared' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "memberships_keep_personal_space_personal"
BEFORE INSERT OR UPDATE ON "memberships"
FOR EACH ROW EXECUTE FUNCTION "keep_personal_space_personal"();

-- Nobody can enter a space without members: it goes with its memories.
CREATE FUNCTION "delete_empty_space"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "spaces" s
  WHERE s."id" = OLD."space_id" AND NOT EXISTS (SELECT 1 FROM "memberships" m WHERE m."space_id" = OLD."space_id");
  RETURN OLD;
END;
$$;

CREATE TRIGGER "memberships_delete_empty_space"
AFTER DELETE ON "memberships"
FOR EACH ROW EXECUTE FUNCTION "delete_empty_space"();


-- Everyone who was already here, and their memories.
INSERT INTO "spaces" ("id", "kind", "created_by", "created_at")
SELECT "id", 'personal', "id", "created_at" FROM "users" ON CONFLICT DO NOTHING;
INSERT INTO "memberships" ("space_id", "user_id", "role", "created_at")
SELECT "id", "id", 'owner', "created_at" FROM "users" ON CONFLICT DO NOTHING;
UPDATE "memories" SET "space_id" = "user_id" WHERE "space_id" IS NULL;

ALTER TABLE "memories" ALTER COLUMN "space_id" SET NOT NULL;

-- CreateIndex
CREATE INDEX "memories_space_id_created_at_id_idx" ON "memories"("space_id", "created_at", "id");

-- AddForeignKey
ALTER TABLE "memories" ADD CONSTRAINT "memories_space_id_fkey" FOREIGN KEY ("space_id") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
