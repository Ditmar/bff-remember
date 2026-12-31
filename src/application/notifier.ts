import { alertTime, type NotificationKind, TOO_LATE, wordsFor } from '../domain/notification.ts'
import type { Flags } from './flags.ts'
import type { JobHandler, Jobs } from './jobs.ts'
import type { Clock, Logger, MemoryRepository, NotificationRepository, PushSender } from './ports.ts'
import { Worker } from './worker.ts'

export const SEND = 'notification.send'
export const CHECK = 'notification.check'
/** What the service says of each one can take that long. */
const CHECK_AFTER = 20 * 60_000

/**
 * Warns people of what is in shared spaces. What is in the personal one is up to
 * the phone, that does it without a connection: so nobody is warned twice. It looks
 * at what there is at each moment, so a date that changes, something done or a person
 * who leaves need nothing else.
 */
export class Notifier extends Worker {
  constructor(
    private readonly repository: NotificationRepository,
    private readonly memories: Pick<MemoryRepository, 'get'>,
    /** Null: a server that can't send them. */
    private readonly push: PushSender | null,
    private readonly flags: Pick<Flags, 'isOn'>,
    private readonly jobs: Pick<Jobs, 'notify'>,
    logger: Logger,
    private readonly clock: Clock = () => new Date(),
  ) {
    super('notifier', logger, 30_000)
  }

  protected async doBatch(): Promise<boolean> {
    if (!this.push || !(await this.flags.isOn('serverNotifications'))) return false
    const now = this.clock()
    const due = (await this.repository.due(now)).flatMap(({ dueAt, hasTime, timeZone, ...who }) => {
      const at = alertTime(dueAt, hasTime, timeZone)
      return at <= now && now.getTime() - at.getTime() < TOO_LATE ? [{ ...who, kind: 'due' as const, key: `due:${who.memoryId}:${at.toISOString()}` }] : []
    })
    if (due.length && (await this.repository.add(due, SEND, now))) this.jobs.notify()
    return false
  }

  readonly send: JobHandler = async ({ payload }) => {
    const id = String(payload.id)
    const found = await this.repository.find(id)
    if (!found || !this.push || this.clock().getTime() - found.createdAt.getTime() > TOO_LATE) return
    const { userId, memoryId, kind } = found
    // A moment ago it was so. Now it can be done, deleted or not theirs to see.
    const memory = await this.memories.get(userId, memoryId)
    if (!memory?.task || memory.task.completedAt) return
    const phones = await this.repository.phones(userId, id, this.clock())
    if (phones.length === 0) return

    const results = await this.push.send(
      phones.map(({ token, language, showsContent }) => ({
        token, id, ...wordsFor(kind as NotificationKind, language, showsContent ? memory.text : null), data: { memoryId, owner: userId },
      })),
    )
    const sent = results.flatMap(({ ticket }, i) => (ticket ? [{ token: phones[i]!.token, ticket }] : []))
    await this.repository.sent(id, sent, CHECK, new Date(this.clock().getTime() + CHECK_AFTER))
    await this.forget(phones.filter((_, i) => results[i]?.problem === 'gone').map(({ token }) => token))
    // Only for those it did not reach: the others are already written down.
    if (results.some(({ problem }) => problem === 'later')) throw new PushFailed()
  }

  /** Asks how it went: only then is it known that an app was removed. */
  readonly check: JobHandler = async ({ payload }) => {
    if (!this.push) return
    const tickets = await this.repository.tickets(String(payload.id))
    if (tickets.length === 0) return
    const gone = new Set(await this.push.gone(tickets.map(({ ticket }) => ticket)))
    await this.forget(tickets.filter(({ ticket }) => gone.has(ticket)).map(({ token }) => token))
  }

  private async forget(tokens: string[]): Promise<void> {
    if (tokens.length) await this.repository.forgetPhones(tokens)
  }
}

class PushFailed extends Error {
  override readonly name = 'PushFailed'
}
