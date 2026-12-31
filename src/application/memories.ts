import { randomUUID } from 'node:crypto'
import { AppError } from '../domain/errors.ts'
import { withoutText } from '../domain/fact.ts'
import {
  createMemory,
  editMemory,
  indexableContent,
  sameChecklist,
  setCompleted,
  type Memory,
  type MemoryChanges,
  type MemoryInput,
} from '../domain/memory.ts'
import { type Action, type Audience, can, canWrite, EVERYONE } from '../domain/permissions.ts'
import type { Changed, Clock, MemoryFilter, MemoryRepository, NewJob, Page, Place } from './ports.ts'
import type { Entered, Spaces } from './spaces.ts'

export class Memories {
  constructor(
    private readonly repository: MemoryRepository,
    private readonly spaces: Spaces,
    /** Signals that there is something to do in the background; does not wait for it. */
    private readonly notify: () => void = () => {},
    private readonly clock: Clock = () => new Date(),
    /** What to do later with what someone wrote. It is saved with the memory. */
    private readonly plan: (memory: Memory, userId: string) => Promise<NewJob[]> = async () => [],
    /** Refuses a customer that the person can't see there. */
    private readonly checkCustomer: (place: Entered, customerId: string) => Promise<void> = async () => {},
    /** Whether new series can be made. */
    private readonly canRepeat: () => Promise<boolean> = async () => true,
  ) {}

  /**
   * With an `id` made by the app, retrying after a network failure does not
   * duplicate the memory: the one already saved is returned. The same goes for
   * the same message of a channel, whatever its `id`. The jobs are written with it.
   */
  async create(
    place: Entered,
    input: MemoryInput,
    id: string = randomUUID(),
    jobs: NewJob[] = [],
  ): Promise<{ memory: Memory; isNew: boolean }> {
    const existing = await this.savedBefore(place, id, input)
    if (existing) return { memory: existing, isNew: false }

    if (!canWrite(place.space)) throw forbidden('You can only read in this space.')
    await this.checkRepeat(input.task)
    if (input.audience) await this.checkAudience(place, input.audience)
    if (input.customerId) await this.checkCustomer(place, input.customerId)
    const memory = createMemory(id, place, input, this.clock())
    if (!(await this.repository.create(memory, [...jobs, ...(await this.plan(memory, memory.userId))]))) {
      const saved = await this.savedBefore(place, id, input)
      if (!saved) throw alreadyInUse()
      return { memory: saved, isNew: false }
    }
    this.notify()
    return { memory, isNew: true }
  }

  async get(userId: string, id: string): Promise<Memory> {
    const memory = await this.repository.get(userId, id)
    if (!memory) throw notFound()
    return memory
  }

  list(place: Place, filter: MemoryFilter): Promise<Page<Memory>> {
    return this.repository.list(place, filter)
  }

  /** `seenAt` is the `updatedAt` the person was looking at when they made the changes. Only who wrote it says who sees it. */
  async edit(userId: string, id: string, changes: MemoryChanges, seenAt: Date): Promise<Memory> {
    const { memory: current, place } = await this.getTo('edit', userId, id)
    if (current.updatedAt.getTime() !== seenAt.getTime()) throw changedElsewhere()
    await this.checkRepeat(changes.task, current)
    if (changes.audience) {
      if (current.userId !== userId) throw forbidden('Only who wrote it can choose who sees it.')
      await this.checkAudience(place, changes.audience)
    }
    if (changes.customerId && changes.customerId !== current.customerId) await this.checkCustomer(place, changes.customerId)
    const edited = editMemory(current, changes, this.clock())
    const reindex = indexableContent(current) !== indexableContent(edited)
    await this.save(userId, edited, current, {
      action: 'edit',
      content: reindex,
      checklist: !sameChecklist(current.checklist, edited.checklist),
      audience: changes.audience !== undefined,
    }, reindex ? await this.plan(edited, userId) : [])
    if (!reindex) return edited
    this.notify()
    return { ...edited, facts: withoutText(edited.facts), revision: edited.revision + 1, indexed: false }
  }

  /** Only who wrote it takes it to another of their spaces, with all it has. Those who could see it there don't any more. */
  async move(userId: string, id: string, to: Entered, audience: Audience = EVERYONE, seenAt: Date): Promise<Memory> {
    const { memory } = await this.getTo('edit', userId, id)
    if (memory.userId !== userId) throw forbidden('Only who wrote it can move it.')
    if (!canWrite(to.space)) throw forbidden('You can only read in this space.')
    if (audience !== EVERYONE) await this.checkAudience(to, audience)
    if (memory.spaceId === to.spaceId) return to.space.kind === 'personal' ? memory : this.edit(userId, id, { audience }, seenAt)
    if (!(await this.repository.move(userId, id, { spaceId: to.spaceId, audience }, seenAt, this.clock()))) throw changedElsewhere()
    return this.get(userId, id)
  }

  /** `seen`: in a series, the date of the one that the person saw. */
  async setCompleted(userId: string, id: string, completed: boolean, seen?: Date | null): Promise<Memory> {
    const { memory: current } = await this.getTo('complete', userId, id)
    const edited = setCompleted(current, completed, this.clock(), seen)
    if (edited === current) return current
    await this.save(userId, edited, current, { action: 'complete', content: false, checklist: false, audience: false })
    return edited
  }

  /**
   * Marks one item of a list. Repeating it changes nothing, and several at once
   * don't get in the way of each other.
   */
  async setItemCompleted(userId: string, id: string, itemId: string, completed: boolean): Promise<Memory> {
    await this.getTo('complete', userId, id)
    await this.repository.setItemCompleted(userId, id, itemId, completed, this.clock())
    const memory = await this.get(userId, id)
    if (!memory.checklist.some((item) => item.id === itemId)) {
      throw new AppError('not_found', "We couldn't find that item of the list.")
    }
    return memory
  }

  async delete(userId: string, id: string): Promise<void> {
    await this.getTo('delete', userId, id)
    if (!(await this.repository.delete(userId, id))) throw notFound()
  }

  /** The memory, if the person can do that with it. One they can't see does not exist for them. */
  async getTo(action: Action, userId: string, id: string): Promise<{ memory: Memory; place: Entered }> {
    const memory = await this.get(userId, id)
    const place = await this.spaces.enter(userId, memory.spaceId)
    if (!can(action, place.space, memory.userId === userId)) throw forbidden("You can't do that with this memory.")
    return { memory, place }
  }

  /** One that already repeats can always be changed. */
  async checkRepeat(task: MemoryInput['task'], current?: Memory): Promise<void> {
    if (task?.repeat && !current?.task?.repeat && !(await this.canRepeat())) throw new AppError('feature_off', 'Reminders that repeat are not available right now.')
  }

  private async checkAudience({ spaceId, space }: Entered, audience: Audience): Promise<void> {
    if (space.kind === 'personal') throw new AppError('invalid_input', 'Nobody else is in your personal space.')
    if (audience.until && audience.until <= this.clock()) throw new AppError('past_date', 'Choose a date in the future.')
    if (!(await this.spaces.areMembers(spaceId, audience.with))) {
      throw new AppError('invalid_input', 'Choose people of this space.')
    }
  }

  /** What an earlier try saved. The id of a memory that someone else wrote is taken. */
  private async savedBefore({ userId }: Place, id: string, { source }: MemoryInput): Promise<Memory | null> {
    const memory = await this.repository.get(userId, id)
    if (memory && memory.userId !== userId) throw alreadyInUse()
    return memory ?? (source?.id ? this.repository.findBySource(userId, source) : null)
  }

  private async save(
    userId: string,
    edited: Memory,
    read: Memory,
    changed: Changed,
    jobs: NewJob[] = [],
  ): Promise<void> {
    if (await this.repository.save(userId, edited, read.updatedAt, changed, jobs)) return
    await this.get(userId, read.id)
    throw changedElsewhere()
  }
}

function forbidden(message: string): AppError {
  return new AppError('forbidden', message)
}

function alreadyInUse(): AppError {
  return new AppError('conflict', 'That identifier is already in use.')
}

function changedElsewhere(): AppError {
  return new AppError('conflict', 'This memory changed on another device. Open it again.')
}

function notFound(): AppError {
  return new AppError('not_found', "We couldn't find that memory.")
}
