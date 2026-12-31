import { randomUUID } from 'node:crypto'
import { AppError } from '../domain/errors.ts'
import { imageTypeOf, MAX_PHOTO_BYTES, MAX_PHOTOS, type Photo } from '../domain/photo.ts'
import type { Flags } from './flags.ts'
import type { Memories } from './memories.ts'
import type { Clock, Logger, NewJob, PhotoDeletionQueue, PhotoRepository, PhotoStorage } from './ports.ts'

/** Photos of memories. The files are in the storage; the database knows which belong to whom. */
export class Photos {
  constructor(
    private readonly repository: PhotoRepository,
    private readonly memories: Pick<Memories, 'getTo'>,
    private readonly deletions: PhotoDeletionQueue,
    /** Null when the server has none: then the photos flag is always off. */
    private readonly storage: PhotoStorage | null,
    private readonly flags: Flags,
    private readonly logger: Logger,
    /** Signals that there are files to delete or to read; does not wait for it. */
    private readonly notify: () => void = () => {},
    private readonly clock: Clock = () => new Date(),
    /** What to do later with a new photo. It is saved with it. */
    private readonly plan: (memoryId: string, id: string, userId: string) => Promise<NewJob[]> = async () => [],
  ) {}

  /** With the same `id`, trying again gives back the photo already saved. */
  async add(userId: string, memoryId: string, id: string, bytes: Uint8Array): Promise<{ photo: Photo; isNew: boolean }> {
    const existing = await this.repository.find(userId, id)
    if (existing) return sameOne(existing, memoryId)

    if (!this.storage || !(await this.flags.isOn('photos'))) {
      throw new AppError('feature_off', 'Photos are not available right now.')
    }
    const contentType = imageTypeOf(bytes)
    if (!contentType) throw new AppError('invalid_photo', 'Use a photo in JPEG, PNG or WebP.')
    if (bytes.length > MAX_PHOTO_BYTES) throw new AppError('too_large', 'The photo is too big.')
    // Checked before uploading anything. `add` checks it again, safely.
    await this.memories.getTo('edit', userId, memoryId)
    const count = await this.repository.count(userId, memoryId)
    if (count === null) throw notFound()
    if (count >= MAX_PHOTOS) throw tooMany()

    const photo = { id, memoryId, key: `${userId}/${randomUUID()}`, contentType, size: bytes.length, createdAt: this.clock() }
    try {
      await this.storage.put(photo.key, bytes, contentType)
    } catch (err) {
      this.logger.error({ err, size: photo.size, contentType }, 'Could not save a photo file')
      throw new AppError('storage_failed', "We couldn't save the photo. Try again.")
    }
    const result = await this.repository.add(userId, photo, MAX_PHOTOS, await this.plan(memoryId, id, userId))
    if (result === 'added') {
      this.notify()
      return { photo, isNew: true }
    }

    // The file was uploaded for nothing.
    await this.deletions.queue(photo.key)
    this.notify()
    if (result === 'taken') {
      const winner = await this.repository.find(userId, id)
      if (winner) return sameOne(winner, memoryId)
    }
    throw result === 'full' ? tooMany() : notFound()
  }

  async remove(userId: string, memoryId: string, id: string): Promise<void> {
    await this.memories.getTo('edit', userId, memoryId)
    if (!(await this.repository.delete(userId, memoryId, id))) {
      throw new AppError('not_found', "We couldn't find that photo.")
    }
    this.notify()
  }

  /** Where the app can see it for a while, without the token. Null if there is no storage. */
  readonly urlOf = async (photo: Photo): Promise<string | null> =>
    this.storage ? this.storage.url(photo.key, this.clock()) : null
}

function sameOne({ photo, isVisible }: { photo: Photo; isVisible: boolean }, memoryId: string) {
  if (!isVisible || photo.memoryId !== memoryId) {
    throw new AppError('conflict', 'That identifier is already in use.')
  }
  return { photo, isNew: false }
}

const notFound = () => new AppError('not_found', "We couldn't find that memory.")
const tooMany = () => new AppError('too_many_photos', `A memory can have up to ${MAX_PHOTOS} photos.`)
