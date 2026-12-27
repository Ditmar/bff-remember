import type { Clock, Logger, PhotoDeletionQueue, PhotoStorage } from './ports.ts'

const BATCH = 50
const CLAIM = 2 * 60_000
const BASE_DELAY = 30_000
const MAX_DELAY = 6 * 60 * 60_000

/**
 * Deletes from the storage the files of photos that are gone. The database
 * queues them by itself whenever a photo is deleted, also with its memory or
 * its account, so none is forgotten if the storage is down for a while.
 */
export class PhotoCleaner {
  private timer: NodeJS.Timeout | undefined
  private running: Promise<void> | undefined
  private runAgain = false
  private stopped = false

  constructor(
    private readonly queue: PhotoDeletionQueue,
    private readonly storage: PhotoStorage | null,
    private readonly logger: Logger,
    private readonly clock: Clock = () => new Date(),
  ) {}

  start(interval = 60_000): void {
    this.timer = setInterval(this.notify, interval)
    this.notify()
  }

  async stop(): Promise<void> {
    this.stopped = true
    clearInterval(this.timer)
    await this.running
  }

  readonly notify = (): void => {
    if (this.stopped || !this.storage) return
    if (this.running) {
      this.runAgain = true
      return
    }
    this.running = this.cleanAll()
      .catch((err: unknown) => this.logger.error({ err }, 'The photo cleaner failed'))
      .finally(() => {
        this.running = undefined
        if (this.runAgain) {
          this.runAgain = false
          this.notify()
        }
      })
  }

  /** Deletes everything that is due and waits for it. */
  async drain(): Promise<void> {
    this.notify()
    while (this.running) await this.running
  }

  private async cleanAll(): Promise<void> {
    while (!this.stopped && (await this.cleanBatch())) {
      // Keep going with the next batch.
    }
  }

  private async cleanBatch(): Promise<boolean> {
    const now = this.clock()
    const due = await this.queue.claim(BATCH, now, new Date(now.getTime() + CLAIM))
    for (const { key, attempts } of due) {
      try {
        await this.storage!.delete(key)
        await this.queue.done(key)
      } catch (err) {
        this.logger.error({ err, attempts }, 'Could not delete a photo file; will retry')
        const delay = Math.min(BASE_DELAY * 2 ** Math.min(attempts - 1, 12), MAX_DELAY) * (0.5 + Math.random())
        await this.queue.retryLater(key, new Date(this.clock().getTime() + delay))
      }
    }
    return due.length === BATCH
  }
}
