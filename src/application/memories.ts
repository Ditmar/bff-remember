import { randomUUID } from 'node:crypto'
import { AppError } from '../domain/errors.ts'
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
import type { Clock, MemoryFilter, MemoryRepository, Page, Place } from './ports.ts'

export class Memories {
  constructor(
    private readonly repository: MemoryRepository,
    /** Signals that there is something to index; does not wait for it. */
    private readonly notifyIndexer: () => void = () => {},
    private readonly clock: Clock = () => new Date(),
  ) {}

  /**
   * With an `id` made by the app, retrying after a network failure does not
   * duplicate the memory: the one already saved is returned.
   */
  async create(
    place: Place,
    input: MemoryInput,
    id: string = randomUUID(),
  ): Promise<{ memory: Memory; isNew: boolean }> {
    const existing = await this.savedBefore(place, id)
    if (existing) return { memory: existing, isNew: false }

    const memory = createMemory(id, place, input, this.clock())
    if (!(await this.repository.create(memory))) {
      const saved = await this.savedBefore(place, id)
      if (!saved) throw alreadyInUse()
      return { memory: saved, isNew: false }
    }
    this.notifyIndexer()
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

  /** `seenAt` is the `updatedAt` the person was looking at when they made the changes. */
  async edit(userId: string, id: string, changes: MemoryChanges, seenAt: Date): Promise<Memory> {
    const current = await this.get(userId, id)
    if (current.updatedAt.getTime() !== seenAt.getTime()) throw changedElsewhere()
    const edited = editMemory(current, changes, this.clock())
    const reindex = indexableContent(current) !== indexableContent(edited)
    await this.save(userId, edited, current, { content: reindex, checklist: !sameChecklist(current.checklist, edited.checklist) })
    if (!reindex) return edited
    this.notifyIndexer()
    return { ...edited, indexed: false }
  }

  async setCompleted(userId: string, id: string, completed: boolean): Promise<Memory> {
    const current = await this.get(userId, id)
    const edited = setCompleted(current, completed, this.clock())
    await this.save(userId, edited, current, { content: false, checklist: false })
    return edited
  }

  /**
   * Marks one item of a list. Repeating it changes nothing, and several at once
   * don't get in the way of each other.
   */
  async setItemCompleted(userId: string, id: string, itemId: string, completed: boolean): Promise<Memory> {
    await this.repository.setItemCompleted(userId, id, itemId, completed, this.clock())
    const memory = await this.get(userId, id)
    if (!memory.checklist.some((item) => item.id === itemId)) {
      throw new AppError('not_found', "We couldn't find that item of the list.")
    }
    return memory
  }

  async delete(userId: string, id: string): Promise<void> {
    if (!(await this.repository.delete(userId, id))) throw notFound()
  }

  /** What an earlier try saved. The id of a memory that someone else wrote is taken. */
  private async savedBefore({ userId }: Place, id: string): Promise<Memory | null> {
    const memory = await this.repository.get(userId, id)
    if (memory && memory.userId !== userId) throw alreadyInUse()
    return memory
  }

  private async save(
    userId: string,
    edited: Memory,
    read: Memory,
    changed: { content: boolean; checklist: boolean },
  ): Promise<void> {
    if (await this.repository.save(userId, edited, read.updatedAt, changed)) return
    await this.get(userId, read.id)
    throw changedElsewhere()
  }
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
