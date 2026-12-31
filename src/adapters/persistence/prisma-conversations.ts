import type { Clock, ConversationRepository, Looked, NewJob, Place, ReplyDetails, StoredMessage } from '../../application/ports.ts'
import type { Channel } from '../../domain/channel.ts'
import type { ChatMessage, ChatReference } from '../../domain/conversation.ts'
import { Prisma } from '../../generated/prisma/client.ts'
import { isVisible, visibleTo } from './access.ts'
import { insertJobs } from './prisma-jobs.ts'
import { repeatOf } from './prisma-memories.ts'
import type { PrismaClient } from './prisma.ts'

const withReferences = { references: { select: { memoryId: true, version: true, isShown: true } } } satisfies Prisma.ChatMessageInclude
type Row = Prisma.ChatMessageGetPayload<{ include: typeof withReferences }>

const toDomain = ({ conversationId: _, claimedUntil: __, author, reply, ...row }: Row): StoredMessage => ({
  ...row, author: author as ChatMessage['author'], reply: reply as ReplyDetails | null,
})

export class PrismaConversations implements ConversationRepository {
  constructor(
    private readonly db: PrismaClient,
    private readonly clock: Clock,
  ) {}

  async open({ userId, spaceId }: Place, channel: Channel, now: Date): Promise<string> {
    const key = { userId, spaceId, channel }
    await this.db.conversation.createMany({ data: { ...key, createdAt: now }, skipDuplicates: true })
    return (await this.db.conversation.findUniqueOrThrow({ where: { userId_spaceId_channel: key } })).id
  }

  async find({ userId, spaceId }: Place, channel: Channel): Promise<string | null> {
    return (await this.db.conversation.findUnique({ where: { userId_spaceId_channel: { userId, spaceId, channel } } }))?.id ?? null
  }

  claim(conversationId: string, { id, text, at }: Pick<ChatMessage, 'id' | 'text' | 'at'>, claimedUntil: Date, forget: NewJob): ReturnType<ConversationRepository['claim']> {
    return this.db.$transaction(async (tx) => {
      const { count } = await tx.chatMessage.createMany({ data: { id, conversationId, author: 'person', text, at, claimedUntil }, skipDuplicates: true })
      if (count) {
        await tx.$executeRaw(insertJobs([forget]))
        return 'claimed'
      }
      const known = await tx.chatMessage.findUnique({ where: { id, conversationId, author: 'person' } })
      if (!known || (!known.isErased && known.text !== text)) return 'taken'
      if (await tx.chatMessage.count({ where: { replyTo: id } })) return 'answered'
      const again = await tx.chatMessage.updateMany({ where: { id, OR: [{ claimedUntil: null }, { claimedUntil: { lte: at } }] }, data: { claimedUntil } })
      return again.count ? 'claimed' : 'busy'
    })
  }

  async release(id: string): Promise<void> {
    await this.db.chatMessage.updateMany({ where: { id }, data: { claimedUntil: null } })
  }

  async latest(conversationId: string, limit: number, before?: Date): Promise<StoredMessage[]> {
    const rows = await this.db.chatMessage.findMany({
      where: { conversationId, ...(before && { at: { lt: before } }) }, include: withReferences, orderBy: [{ at: 'desc' }, { id: 'desc' }], take: limit,
    })
    return rows.map(toDomain).reverse()
  }

  async replyTo(messageId: string): Promise<StoredMessage | null> {
    const row = await this.db.chatMessage.findUnique({ where: { replyTo: messageId }, include: withReferences })
    return row && toDomain(row)
  }

  answer(messageId: string, { references, reply, ...message }: Parameters<ConversationRepository['answer']>[1], told: ChatReference[]): Promise<boolean> {
    return this.db.$transaction(async (tx) => {
      const [asked] = await tx.chatMessage.updateManyAndReturn({ where: { id: messageId }, data: { claimedUntil: null } })
      if (!asked) return false
      const { count } = await tx.chatMessage.createMany({
        data: { ...message, conversationId: asked.conversationId, author: 'assistant', replyTo: messageId, reply: reply as unknown as Prisma.InputJsonValue }, skipDuplicates: true,
      })
      const rows = [...(count ? references.map((one) => ({ ...one, messageId: message.id })) : []), ...told.map((one) => ({ ...one, messageId }))]
      await tx.chatReference.createMany({ data: rows, skipDuplicates: true })
      return true
    })
  }

  async look({ userId, spaceId }: Place, ids: string[]): Promise<Map<string, Looked>> {
    if (!ids.length) return new Map()
    const rows = await this.db.memory.findMany({ where: { AND: [{ id: { in: ids } }, visibleTo(userId, this.clock(), spaceId)] }, select: { id: true, text: true, updatedAt: true, dueAt: true, dueHasTime: true, dueRepeat: true, completedAt: true } })
    return new Map(rows.map(({ id, text, updatedAt, dueAt, dueHasTime, dueRepeat, completedAt }) => {
      const repeat = repeatOf(dueRepeat)
      return [id, { version: updatedAt, text, due: dueAt && !completedAt ? { at: dueAt, hasTime: dueHasTime, ...(repeat && { repeat: { days: repeat.days, until: repeat.until } }) } : null }]
    }))
  }

  async link(userId: string, actionId: string, memoryId: string): Promise<void> {
    // The message that offered it, and the one of the person that asked for it.
    await this.db.$executeRaw`
      INSERT INTO chat_references (message_id, memory_id, version, is_shown)
      SELECT told.id, m.id, m.updated_at, true
      FROM chat_messages offer
      JOIN conversations c ON c.id = offer.conversation_id AND c.user_id = ${userId}::uuid
      JOIN chat_messages told ON told.id IN (offer.id, offer.reply_to)
      JOIN memories m ON m.id = ${memoryId}::uuid AND ${isVisible(userId, this.clock())}
      WHERE offer.reply -> 'written' @> jsonb_build_array(jsonb_build_object('actionId', ${actionId}::text))
      ON CONFLICT (message_id, memory_id) DO UPDATE SET version = excluded.version, is_shown = true`
  }

  async forget(conversationId: string, before: Date): Promise<void> {
    await this.db.chatMessage.deleteMany({ where: { conversationId, at: { lt: before } } })
  }

  async clear({ userId, spaceId }: Place, channel: Channel): Promise<void> {
    await this.db.conversation.deleteMany({ where: { userId, spaceId, channel } })
  }
}
