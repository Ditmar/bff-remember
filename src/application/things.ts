import { type Thing, thingsOf } from '../domain/things.ts'
import type { LoanRepository, MemoryRepository, Place } from './ports.ts'

/** The things of a house, worked out each time from the notes that the person can see. */
export class Things {
  constructor(
    private readonly memories: Pick<MemoryRepository, 'aboutThings'>,
    private readonly names: Pick<LoanRepository, 'aliases'>,
  ) {}

  async list(place: Place): Promise<Thing[]> {
    const [memories, aliases] = await Promise.all([this.memories.aboutThings(place), this.names.aliases(place)])
    return thingsOf(memories, aliases)
  }
}
