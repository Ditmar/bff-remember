import type { Clock, Logger, PhotoDeletionQueue, PhotoStorage } from './ports.ts'
import { backoff, Worker } from './worker.ts'

const BATCH = 50
const CLAIM = 2 * 60_000
const BASE_DELAY = 30_000
const MAX_DELAY = 6 * 60 * 60_000

/**
 * Deletes from the storage the files of photos that are gone. The database
 * queues them by itself whenever a photo is deleted, also with its memory or
 * its account, so none is forgotten if the storage is down for a while.
 */
export class PhotoCleaner extends Worker {
  constructor(
    private readonly queue: PhotoDeletionQueue,
    private readonly storage: PhotoStorage | null,
    logger: Logger,
    private readonly clock: Clock = () => new Date(),
  ) {
    super('photo cleaner', logger, 60_000)
  }

  protected async doBatch(): Promise<boolean> {
    if (!this.storage) return false
    const now = this.clock()
    const due = await this.queue.claim(BATCH, now, new Date(now.getTime() + CLAIM))
    for (const { key, attempts } of due) {
      try {
        await this.storage.delete(key)
        await this.queue.done(key)
      } catch (err) {
        this.logger.error({ err, attempts }, 'Could not delete a photo file; will retry')
        await this.queue.retryLater(key, new Date(this.clock().getTime() + backoff(attempts - 1, BASE_DELAY, MAX_DELAY)))
      }
    }
    return due.length === BATCH
  }
}
