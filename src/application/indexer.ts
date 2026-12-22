import type { Clock, EmbeddingGenerator, IndexQueue, Logger } from './ports.ts'

const BATCH = 32
const CLAIM = 2 * 60_000
const BASE_DELAY = 15_000
const MAX_DELAY = 60 * 60_000

/** Computes missing vectors in the background. Saving a memory never waits for it. */
export class Indexer {
  private timer: NodeJS.Timeout | undefined
  private running: Promise<void> | undefined
  private runAgain = false
  private stopped = false

  constructor(
    private readonly queue: IndexQueue,
    private readonly embeddings: EmbeddingGenerator,
    private readonly logger: Logger,
    private readonly clock: Clock = () => new Date(),
  ) {}

  start(interval = 15_000): void {
    this.timer = setInterval(this.notify, interval)
    this.notify()
  }

  async stop(): Promise<void> {
    this.stopped = true
    clearInterval(this.timer)
    await this.running
  }

  readonly notify = (): void => {
    if (this.stopped) return
    if (this.running) {
      this.runAgain = true
      return
    }
    this.running = this.processAll()
      .catch((err: unknown) => this.logger.error({ err }, 'The indexer failed'))
      .finally(() => {
        this.running = undefined
        if (this.runAgain) {
          this.runAgain = false
          this.notify()
        }
      })
  }

  /** Indexes everything that is due and waits for it, including work in progress. */
  async drain(): Promise<void> {
    this.notify()
    while (this.running) await this.running
  }

  private async processAll(): Promise<void> {
    while (!this.stopped && (await this.processBatch())) {
      // Keep going with the next batch.
    }
  }

  private async processBatch(): Promise<boolean> {
    const now = this.clock()
    const { model } = this.embeddings
    const jobs = await this.queue.claim(model, BATCH, now, new Date(now.getTime() + CLAIM))
    if (jobs.length === 0) return false
    try {
      const vectors = await this.embeddings.generate(jobs.map((j) => j.content), 'document')
      if (vectors.length !== jobs.length) throw new Error('The provider returned the wrong number of vectors')
      for (const [i, job] of jobs.entries()) await this.queue.complete(job, vectors[i]!, model)
    } catch (err) {
      this.logger.error({ err, count: jobs.length }, 'Could not index; will retry')
      for (const job of jobs) {
        // The jitter splits up failed batches, so one bad memory can't hold back the rest.
        const delay = Math.min(BASE_DELAY * 2 ** Math.min(job.attempts, 10), MAX_DELAY) * (0.5 + Math.random())
        await this.queue.retryLater(job, new Date(this.clock().getTime() + delay))
      }
    }
    return true
  }
}
