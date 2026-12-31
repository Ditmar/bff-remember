import { randomUUID } from 'node:crypto'
import { type Channel, type ChatMessage, type ChatReference, type Context, type ContextLimits, contextOf } from '../domain/conversation.ts'
import { AppError } from '../domain/errors.ts'
import type { Assistant, Message, Reply } from './agent/assistant.ts'
import type { Flags } from './flags.ts'
import type { Members } from './members.ts'
import type { Memories } from './memories.ts'
import type { Clock, ConversationRepository, Job, Logger, ReplyDetails, StoredMessage } from './ports.ts'
import type { Entered, Spaces } from './spaces.ts'
import { authorsIn, excerptOf, reference } from './tools/reference.ts'
import type { Principal } from './tools/toolbox.ts'

export const FORGET_CHAT = 'forget_chat'
const DAY = 24 * 60 * 60_000
const EXCERPT = 200

export interface ConversationLimits {
  context: ContextLimits
  retentionDays: number
  /** Longer than the assistant takes. After it, whoever was answering is gone. */
  claimMs: number
}

/** A message as the person sees it now. */
export interface ShownMessage extends ChatMessage {
  reply: (Omit<ReplyDetails, 'sources' | 'route' | 'stopped'> & { sources: { memoryId: string; text: string }[] }) | null
}

/** `busy`: someone is still answering it. */
export type Said = { status: 'answered'; message: ShownMessage } | { status: 'busy' }

/**
 * What a person and the assistant say to each other. Each space and each channel has its own, so
 * nothing of one gets into another. Of what was said before only a little goes with a new message,
 * and the memories that it was about are read again: what is no longer theirs doesn't come back.
 */
export class Conversations {
  constructor(
    private readonly repository: ConversationRepository,
    private readonly assistant: Pick<Assistant, 'answer'>,
    private readonly spaces: Pick<Spaces, 'enter'>,
    private readonly memories: Pick<Memories, 'get'>,
    private readonly members: Pick<Members, 'see'>,
    private readonly flags: Pick<Flags, 'isOn'>,
    private readonly limits: ConversationLimits,
    private readonly logger: Logger,
    private readonly clock: Clock = () => new Date(),
  ) {}

  /** The same message, by its id, is answered once: asking again gives the same answer. */
  async say(channel: Channel, message: Omit<Message, 'history' | 'about'>): Promise<Said> {
    const place = await this.enter(message.principal)
    const at = this.clock()
    const conversation = await this.repository.open(place, channel, at)
    const { retentionDays, claimMs } = this.limits
    await this.repository.forget(conversation, new Date(at.getTime() - retentionDays * DAY))
    const forget = { kind: FORGET_CHAT, key: conversation, payload: {}, userId: place.userId, runAt: new Date(at.getTime() + (retentionDays + 1) * DAY) }
    const claimed = await this.repository.claim(conversation, { id: message.id, text: message.text, at }, new Date(at.getTime() + claimMs), forget)
    if (claimed === 'taken') throw new AppError('conflict', 'That identifier is already in use.')
    if (claimed === 'busy') return { status: 'busy' }
    if (claimed === 'claimed') await this.answer(place, conversation, message, at)
    const reply = await this.repository.replyTo(message.id)
    if (!reply) throw new AppError('not_found', 'That conversation was deleted.')
    return { status: 'answered', message: (await this.show(place, [reply]))[0]! }
  }

  /** The latest, the oldest first. `before`: the `at` of the first one that they have. */
  async list(principal: Principal, channel: Channel, limit: number, before?: Date): Promise<ShownMessage[]> {
    const place = await this.enter(principal)
    const conversation = await this.repository.find(place, channel)
    return conversation ? this.show(place, await this.repository.latest(conversation, limit, before)) : []
  }

  /** What was saved in it stays: only what was said is deleted. */
  async clear(principal: Principal, channel: Channel): Promise<void> {
    await this.repository.clear(await this.spaces.enter(principal.userId, principal.spaceId), channel)
  }

  /** Nobody said anything else in all that time. */
  readonly forget = async ({ key }: Job): Promise<void> => {
    await this.repository.forget(key, new Date(this.clock().getTime() - this.limits.retentionDays * DAY))
  }

  private async enter({ userId, spaceId }: Principal): Promise<Entered> {
    if (!(await this.flags.isOn('agent'))) throw new AppError('feature_off', 'This is not available right now.')
    return this.spaces.enter(userId, spaceId)
  }

  private async answer(place: Entered, conversation: string, message: Omit<Message, 'history' | 'about'>, at: Date): Promise<void> {
    let reply: Reply
    try {
      const { history, about } = await this.context(place, conversation, at)
      reply = await this.assistant.answer({ ...message, history, about: await this.read(place, about) })
    } catch (error) {
      await this.repository.release(message.id)
      throw error
    }
    const { text, kind, route, stopped, written } = reply
    const sources = reply.sources.map(({ memoryId }) => memoryId)
    const saved = written.flatMap(({ memoryId }) => memoryId ?? [])
    const known = await this.repository.look(place, [...new Set([...reply.seen, ...sources, ...saved])])
    // An answer says where it comes from. Anything else may have named what it saw.
    const tells = (id: string) => (kind === 'answer' && sources.length ? sources.includes(id) : true)
    const references = [...known].map(([memoryId, { version }]): ChatReference => ({ memoryId, version, isShown: tells(memoryId) || saved.includes(memoryId) }))
    await this.repository.answer(message.id, {
      id: randomUUID(), text, at: new Date(Math.max(this.clock().getTime(), at.getTime() + 1)),
      reply: { kind, route, stopped, sources, written }, references,
    }, references.filter(({ memoryId }) => saved.includes(memoryId)))
    this.logger.info({ message: message.id, kind, route, stopped, references: references.length }, 'A message was answered')
  }

  private async context(place: Entered, conversation: string, at: Date): Promise<Context> {
    const messages = await this.repository.latest(conversation, this.limits.context.messages, at)
    const known = await this.repository.look(place, idsIn(messages))
    return contextOf(messages, new Map([...known].map(([id, { version }]) => [id, version])), this.limits.context, at)
  }

  private async read(place: Entered, ids: string[]): Promise<NonNullable<Message['about']>> {
    if (!ids.length) return []
    const authorOf = await authorsIn(this.members, place)
    const found = await Promise.all(ids.map((id) => this.memories.get(place.userId, id).catch(() => null)))
    return found.flatMap((memory) => (memory?.spaceId === place.spaceId ? [reference(memory, authorOf)] : []))
  }

  private async show(place: Entered, messages: StoredMessage[]): Promise<ShownMessage[]> {
    const known = await this.repository.look(place, idsIn(messages))
    return messages.map(({ references, reply, ...message }) => {
      const isErased = message.isErased || references.some(({ memoryId, isShown }) => isShown && !known.has(memoryId))
      if (isErased) return { ...message, text: '', isErased, reply: null }
      const sources = (reply?.sources ?? []).flatMap((memoryId) => (known.has(memoryId) ? [{ memoryId, text: excerptOf(known.get(memoryId)!.text, EXCERPT).text }] : []))
      return { ...message, isErased, reply: reply && { kind: reply.kind, written: reply.written, sources } }
    })
  }
}

const idsIn = (messages: StoredMessage[]) => [...new Set(messages.flatMap(({ references }) => references.map(({ memoryId }) => memoryId)))]
