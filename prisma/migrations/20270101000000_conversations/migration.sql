-- CreateTable
CREATE TABLE "conversations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "space_id" UUID NOT NULL,
    "channel" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_messages" (
    "id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "author" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL,
    "reply_to" UUID,
    "reply" JSONB,
    "claimed_until" TIMESTAMPTZ(3),
    "is_erased" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "chat_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_references" (
    "message_id" UUID NOT NULL,
    "memory_id" UUID NOT NULL,
    "version" TIMESTAMPTZ(3) NOT NULL,
    "is_shown" BOOLEAN NOT NULL,

    CONSTRAINT "chat_references_pkey" PRIMARY KEY ("message_id","memory_id")
);

-- CreateIndex
CREATE INDEX "conversations_space_id_idx" ON "conversations"("space_id");

-- CreateIndex
CREATE UNIQUE INDEX "conversations_user_id_space_id_channel_key" ON "conversations"("user_id", "space_id", "channel");

-- CreateIndex
CREATE UNIQUE INDEX "chat_messages_reply_to_key" ON "chat_messages"("reply_to");

-- CreateIndex
CREATE INDEX "chat_messages_conversation_id_at_id_idx" ON "chat_messages"("conversation_id", "at", "id");

-- CreateIndex
CREATE INDEX "chat_references_memory_id_idx" ON "chat_references"("memory_id");

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_space_id_fkey" FOREIGN KEY ("space_id") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_references" ADD CONSTRAINT "chat_references_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "chat_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- What the chat says of a memory goes with it, whatever deletes it.
CREATE FUNCTION erase_chat_about_memory() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE chat_messages SET text = '', reply = NULL, is_erased = true
  WHERE id IN (SELECT message_id FROM chat_references WHERE memory_id = OLD.id AND is_shown);
  RETURN NULL;
END $$;

CREATE TRIGGER memories_erase_chat AFTER DELETE ON "memories"
FOR EACH ROW EXECUTE FUNCTION erase_chat_about_memory();

-- Nor what was said in a space is kept for who left it.
CREATE FUNCTION forget_chat_of_member() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM conversations WHERE user_id = OLD.user_id AND space_id = OLD.space_id;
  RETURN NULL;
END $$;

CREATE TRIGGER memberships_forget_chat AFTER DELETE ON "memberships"
FOR EACH ROW EXECUTE FUNCTION forget_chat_of_member();
