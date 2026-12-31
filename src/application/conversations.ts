import { randomUUID } from 'node:crypto'
import { type Button, buttonsOf, type Channel } from '../domain/channel.ts'
import { type Action, fingerprintOf } from '../domain/action.ts'
import { type ChatMessage, type ChatReference, type Context, type ContextLimits, contextOf } from '../domain/conversation.ts'
import { AppError } from '../domain/errors.ts'
import type { Actions } from './actions.ts'
import type { Assistant, Message, Reply } from './agent/assistant.ts'
import type { Flags } from './flags.ts'
import type { Members } from './members.ts'
import type { Memories } from './memories.ts'
import type { Clock, ConversationRepository, Job, Logger, Looked, StoredMessage } from './ports.ts'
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
  reply: {
    kind: string
    sources: { memoryId: string; text: string }[]
    /** What was written, or waits for the person, as it is now. */
    actions: (Pick<Action, 'id' | 'tool' | 'status' | 'proposal' | 'expiresAt'> & { memory: ({ id: string } & Pick<Looked, 'text' | 'due'>) | null; buttons: Button[] })[]
  } | null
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
    private readonly services: {
      repository: ConversationRepository
      assistant: Pick<Assistant, 'answer'>
      actions: Pick<Actions, 'get'>
      spaces: Pick<Spaces, 'enter'>
      memories: Pick<Memories, 'get'>
      members: Pick<Members, 'see'>
      flags: Pick<Flags, 'isOn'>
      logger: Logger
    },
    private readonly limits: ConversationLimits,
    private readonly clock: Clock = () => new Date(),
  ) {}

  /** The same message, by its id, is answered once: asking again gives the same answer. */
  async say(channel: Channel, message: Omit<Message, 'history' | 'about'>): Promise<Said> {
    const place = await this.enter(message.principal)
    const now = this.clock()
    const conversation = await this.services.repository.open(place, channel, now)
    // After what was said last, although it was in the same instant.
    const [last] = await this.services.repository.latest(conversation, 1)
    const at = new Date(Math.max(now.getTime(), (last?.at.getTime() ?? 0) + 1))
    const { retentionDays, claimMs } = this.limits
    await this.services.repository.forget(conversation, new Date(at.getTime() - retentionDays * DAY))
    const forget = { kind: FORGET_CHAT, key: conversation, payload: {}, userId: place.userId, runAt: new Date(at.getTime() + (retentionDays + 1) * DAY) }
    const claimed = await this.services.repository.claim(conversation, { id: message.id, text: message.text, at }, new Date(at.getTime() + claimMs), forget)
    if (claimed === 'taken') throw new AppError('conflict', 'That identifier is already in use.')
    if (claimed === 'busy') return { status: 'busy' }
    if (claimed === 'claimed') await this.answer(place, conversation, message, at)
    const reply = await this.services.repository.replyTo(message.id)
    if (!reply) throw new AppError('not_found', 'That conversation was deleted.')
    return { status: 'answered', message: (await this.show(place, [reply]))[0]! }
  }

  /** The latest, the oldest first. `before`: the `at` of the first one that they have. */
  async list(principal: Principal, channel: Channel, limit: number, before?: Date): Promise<ShownMessage[]> {
    const place = await this.enter(principal)
    const conversation = await this.services.repository.find(place, channel)
    return conversation ? this.show(place, await this.services.repository.latest(conversation, limit, before)) : []
  }

  /** What was saved in it stays: only what was said is deleted. */
  async clear(principal: Principal, channel: Channel): Promise<void> {
    await this.services.repository.clear(await this.services.spaces.enter(principal.userId, principal.spaceId), channel)
  }

  /** Nobody said anything else in all that time. */
  readonly forget = async ({ key }: Job): Promise<void> => {
    await this.services.repository.forget(key, new Date(this.clock().getTime() - this.limits.retentionDays * DAY))
  }

  private async enter({ userId, spaceId }: Principal): Promise<Entered> {
    if (!(await this.services.flags.isOn('agent'))) throw new AppError('feature_off', 'This is not available right now.')
    return this.services.spaces.enter(userId, spaceId)
  }

  private async answer(place: Entered, conversation: string, message: Omit<Message, 'history' | 'about'>, at: Date): Promise<void> {
    let reply: Reply
    try {
      const { history, about } = await this.context(place, conversation, at)
      reply = await this.services.assistant.answer({ ...message, history, about: await this.read(place, about) })
    } catch (error) {
      await this.services.repository.release(message.id)
      throw error
    }
    const { text, kind, route, stopped, written } = reply
    const sources = reply.sources.map(({ memoryId }) => memoryId)
    const saved = written.flatMap(({ memoryId }) => memoryId ?? [])
    const known = await this.services.repository.look(place, [...new Set([...reply.seen, ...sources, ...saved])])
    // An answer says where it comes from. Anything else may have named what it saw.
    const tells = (id: string) => (kind === 'answer' && sources.length ? sources.includes(id) : true)
    const references = [...known].map(([memoryId, { version }]): ChatReference => ({ memoryId, version, isShown: tells(memoryId) || saved.includes(memoryId) }))
    await this.services.repository.answer(message.id, {
      id: randomUUID(), text, at: new Date(Math.max(this.clock().getTime(), at.getTime() + 1)),
      reply: { kind, route, stopped, sources, written }, references,
    }, references.filter(({ memoryId }) => saved.includes(memoryId)))
    this.services.logger.info({ message: message.id, kind, route, stopped, references: references.length }, 'A message was answered')
  }

  private async context(place: Entered, conversation: string, at: Date): Promise<Context> {
    const messages = await this.services.repository.latest(conversation, this.limits.context.messages, at)
    const known = await this.services.repository.look(place, idsIn(messages))
    return contextOf(messages, new Map([...known].map(([id, { version }]) => [id, version])), this.limits.context, at)
  }

  private async read(place: Entered, ids: string[]): Promise<NonNullable<Message['about']>> {
    if (!ids.length) return []
    const authorOf = await authorsIn(this.services.members, place)
    const found = await Promise.all(ids.map((id) => this.services.memories.get(place.userId, id).catch(() => null)))
    return found.flatMap((memory) => (memory?.spaceId === place.spaceId ? [reference(memory, authorOf)] : []))
  }

  /** They said yes to it. */
  readonly accepted = async ({ id, userId, memoryId }: Action): Promise<void> => {
    if (memoryId) await this.services.repository.link(userId, id, memoryId)
  }

  private async show(place: Entered, messages: StoredMessage[]): Promise<ShownMessage[]> {
    const known = await this.services.repository.look(place, idsIn(messages))
    const written = messages.flatMap(({ reply }) => reply?.written ?? [])
    const found = await Promise.all(written.map(({ actionId }) => this.services.actions.get(place.userId, actionId).catch(() => null)))
    const actions = new Map(found.flatMap((action) => (action ? [[action.id, action]] : [])))
    return messages.map(({ references, reply, ...message }) => {
      const isErased = message.isErased || references.some(({ memoryId, isShown }) => isShown && !known.has(memoryId))
      if (isErased) return { ...message, text: '', isErased, reply: null }
      const sources = (reply?.sources ?? []).flatMap((memoryId) => (known.has(memoryId) ? [{ memoryId, text: excerptOf(known.get(memoryId)!.text, EXCERPT).text }] : []))
      return { ...message, isErased, reply: reply && { kind: reply.kind, sources, actions: reply.written.flatMap(({ actionId }) => (actions.has(actionId) ? [showAction(actions.get(actionId)!, known)] : [])) } }
    })
  }
}

const showAction = (action: Action, known: ReadonlyMap<string, Looked>): NonNullable<ShownMessage['reply']>['actions'][number] => {
  const { id, tool, status, proposal, expiresAt, memoryId } = action
  const now = memoryId ? known.get(memoryId) : undefined
  const memory = now ? { id: memoryId!, text: excerptOf(now.text, EXCERPT).text, due: now.due } : null
  return { id, tool, status, proposal, expiresAt, memory, buttons: status === 'proposed' ? buttonsOf(id, fingerprintOf(action)) : [] }
}

const idsIn = (messages: StoredMessage[]) => [...new Set(messages.flatMap(({ references }) => references.map(({ memoryId }) => memoryId)))]
