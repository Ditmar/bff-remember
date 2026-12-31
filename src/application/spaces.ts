import { AppError } from '../domain/errors.ts'
import { personalSpaceOf, type Space } from '../domain/space.ts'
import type { Place, SpaceRepository } from './ports.ts'

/** Someone in one of their spaces, with what they can do in it. */
export interface Entered extends Place {
  space: Space
}

export class Spaces {
  constructor(private readonly repository: SpaceRepository) {}

  /** The personal one first, then by name. */
  list(userId: string): Promise<Space[]> {
    return this.repository.list(userId)
  }

  /**
   * Where that person asks to be. Without a space it is the personal one, as in
   * apps from before spaces. One they are not in is the same as one that does not exist.
   */
  async enter(userId: string, spaceId: string = personalSpaceOf(userId)): Promise<Entered> {
    const isPersonal = spaceId === personalSpaceOf(userId)
    const space: Space | null = isPersonal
      ? { id: spaceId, kind: 'personal', name: null, role: 'owner' }
      : await this.repository.find(userId, spaceId)
    if (!space) throw new AppError('not_found', "We couldn't find that space.")
    return { userId, spaceId, space }
  }

  areMembers(spaceId: string, userIds: string[]): Promise<boolean> {
    return this.repository.areMembers(spaceId, userIds)
  }
}
