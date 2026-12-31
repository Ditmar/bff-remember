import { alertTime, isWarrantyTime, type NotificationKind, TOO_LATE, warrantyWords, wordsFor } from '../domain/notification.ts'
import type { Memory } from '../domain/memory.ts'
import { occurrences } from '../domain/repeat.ts'
import type { Flags } from './flags.ts'
import type { JobHandler, Jobs } from './jobs.ts'
import type { Clock, Logger, MemoryRepository, NotificationRepository, PushSender } from './ports.ts'
import type { Things } from './things.ts'
import { Worker } from './worker.ts'

export const SEND = 'notification.send'
export const CHECK = 'notification.check'
/** What the service says of each one can take that long. */
const CHECK_AFTER = 20 * 60_000
/** How often the warranties are looked at: they are of a day, not of a minute. */
const WARRANTIES_EVERY = 60 * 60_000
const DAY = 86_400_000

/**
 * Warns people of what is to be done in shared spaces. What is in the personal one is
 * up to the phone, that does it without a connection: so nobody is warned twice. The
 * warranties of both are only here: they come from several notes, and the phone doesn't look. It looks
 * at what there is at each moment, so a date that changes, something done or a person
 * who leaves need nothing else.
 */
export class Notifier extends Worker {
  private warrantiesAt = 0

  constructor(
    private readonly repository: NotificationRepository,
    private readonly memories: Pick<MemoryRepository, 'get'>,
    private readonly things: Pick<Things, 'list'>,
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
    const due = (await this.repository.due(now)).flatMap(({ dueAt, hasTime, repeat, timeZone, ...who }) => {
      // Two days around, as in the search: a day without a time is not at the same moment for everyone.
      const dates = repeat ? occurrences({ dueAt, hasTime }, repeat, new Date(now.getTime() - DAY), 4) : [dueAt]
      return dates.flatMap((date) => {
        const at = alertTime(date, hasTime, timeZone)
        return at <= now && now.getTime() - at.getTime() < TOO_LATE ? [{ ...who, kind: 'due' as const, key: `due:${who.memoryId}:${at.toISOString()}` }] : []
      })
    })
    const all = [...due, ...(await this.warranties(now))]
    if (all.length && (await this.repository.add(all, SEND, now))) this.jobs.notify()
    return false
  }

  private async warranties(now: Date) {
    if (Math.abs(now.getTime() - this.warrantiesAt) < WARRANTIES_EVERY) return []
    this.warrantiesAt = now.getTime()
    const found = []
    for (const { timeZone, ...place } of await this.repository.withWarranties(now)) {
      for (const { warranty, warrantyMemoryId } of await this.things.list(place)) {
        if (!warranty?.until || !warrantyMemoryId || !isWarrantyTime(warranty.until, now, timeZone)) continue
        found.push({ userId: place.userId, memoryId: warrantyMemoryId, kind: 'warranty' as const, key: `warranty:${warrantyMemoryId}:${warranty.until}` })
      }
    }
    return found
  }

  readonly send: JobHandler = async ({ payload }) => {
    const id = String(payload.id)
    const found = await this.repository.find(id)
    if (!found || !this.push || this.clock().getTime() - found.createdAt.getTime() > TOO_LATE) return
    const { userId, memoryId } = found
    const kind = found.kind as NotificationKind
    // A moment ago it was so. Now it can be done, deleted or not theirs to see.
    const memory = await this.memories.get(userId, memoryId)
    const saying = memory && (kind === 'due' ? whatIsDue(memory) : await this.whatEnds(memory, userId, found.key))
    if (!saying) return
    const phones = await this.repository.phones(userId, id, this.clock())
    if (phones.length === 0) return

    const results = await this.push.send(
      phones.map(({ token, language, showsContent }) => ({
        token, id, ...wordsFor(kind, language, showsContent ? saying(language) : null), data: { memoryId, owner: userId },
      })),
    )
    const sent = results.flatMap(({ ticket }, i) => (ticket ? [{ token: phones[i]!.token, ticket }] : []))
    await this.repository.sent(id, sent, CHECK, new Date(this.clock().getTime() + CHECK_AFTER))
    await this.forget(phones.filter((_, i) => results[i]?.problem === 'gone').map(({ token }) => token))
    // Only for those it did not reach: the others are already written down.
    if (results.some(({ problem }) => problem === 'later')) throw new PushFailed()
  }

  private async whatEnds({ id, spaceId }: Memory, userId: string, key: string): Promise<Saying | null> {
    const things = await this.things.list({ userId, spaceId })
    const thing = things.find((one) => one.warrantyMemoryId === id && one.warranty?.until && key.endsWith(`:${one.warranty.until}`))
    return thing ? (language) => warrantyWords(language, thing.name, thing.warranty!.until!) : null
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

/** What it says, in the language of each phone. */
type Saying = (language: string) => string

const whatIsDue = ({ task, text }: Memory): Saying | null => (task && !task.completedAt ? () => text : null)

class PushFailed extends Error {
  override readonly name = 'PushFailed'
}
