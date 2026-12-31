import { AppError } from '../domain/errors.ts'
import type { Memory } from '../domain/memory.ts'
import type { Memories } from './memories.ts'
import type { FactRepository } from './ports.ts'

/** What was read in a memory is a proposal until a person says that it is right. */
export class Facts {
  constructor(
    private readonly repository: FactRepository,
    private readonly memories: Memories,
  ) {}

  /** `value`: the right one, if what was read is wrong. It can be repeated. */
  confirm(userId: string, memoryId: string, id: string, value?: string): Promise<Memory> {
    return this.resolve(userId, memoryId, id, 'confirmed', value)
  }

  reject(userId: string, memoryId: string, id: string): Promise<Memory> {
    return this.resolve(userId, memoryId, id, 'rejected')
  }

  private async resolve(userId: string, memoryId: string, id: string, status: 'confirmed' | 'rejected', value?: string): Promise<Memory> {
    await this.memories.getTo('edit', userId, memoryId)
    if (!(await this.repository.resolve(userId, memoryId, id, status, value))) {
      throw new AppError('not_found', "We couldn't find that detail. The memory may have changed.")
    }
    return this.memories.get(userId, memoryId)
  }
}
