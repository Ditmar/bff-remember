import { errorType } from './intents.ts'
import type { Clock, Job, JobQueue, Logger } from './ports.ts'
import { backoff, Worker } from './worker.ts'

const BATCH = 10
const CLAIM = 5 * 60_000
const BASE_DELAY = 15_000
const MAX_DELAY = 60 * 60_000
export const MAX_ATTEMPTS = 8

/**
 * Does the work of a kind. It can be called again for what was already done, so
 * doing it twice has to be the same as once. If it works for a person, it checks
 * again what they can do: it may have changed since the job was written.
 */
export type JobHandler = (job: Job) => Promise<void>

/** Trying again is of no use: the job goes to those that failed. */
export class PermanentError extends Error {
  override readonly name = 'PermanentError'
}

/** The queue of work for later. What fails too many times stays apart, to be looked at. */
export class Jobs extends Worker {
  private readonly handlers = new Map<string, JobHandler>()

  constructor(
    private readonly queue: JobQueue,
    logger: Logger,
    private readonly clock: Clock = () => new Date(),
  ) {
    super('job queue', logger, 5_000)
  }

  on(kind: string, handler: JobHandler): void {
    this.handlers.set(kind, handler)
  }

  protected async doBatch(): Promise<boolean> {
    // Kinds of another version of the server are left for it.
    const kinds = [...this.handlers.keys()]
    if (kinds.length === 0) return false
    const now = this.clock()
    const due = await this.queue.claim(kinds, BATCH, now, new Date(now.getTime() + CLAIM))
    await Promise.all(due.map((job) => this.do(job)))
    return due.length === BATCH
  }

  private async do(job: Job): Promise<void> {
    try {
      await this.handlers.get(job.kind)!(job)
      await this.queue.done(job)
    } catch (err) {
      // Only the type: a message may have words of people.
      const error = errorType(err)
      const isLast = err instanceof PermanentError || job.attempts >= MAX_ATTEMPTS
      this.logger.error({ error, kind: job.kind, job: job.id, attempts: job.attempts }, isLast ? 'A job failed for good' : 'A job failed; will retry')
      if (isLast) await this.queue.fail(job, error, this.clock())
      else await this.queue.retryLater(job, error, new Date(this.clock().getTime() + backoff(job.attempts - 1, BASE_DELAY, MAX_DELAY)))
    }
  }
}
