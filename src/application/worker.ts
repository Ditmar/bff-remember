import type { Logger } from './ports.ts'

/**
 * Does in the background, batch by batch, what the database has waiting. Several
 * servers can have the same one: each claims different work.
 */
export abstract class Worker {
  private timer: NodeJS.Timeout | undefined
  private running: Promise<void> | undefined
  private runAgain = false
  private stopped = false

  constructor(
    private readonly name: string,
    protected readonly logger: Logger,
    private readonly interval: number,
  ) {}

  /** True if there may be more. */
  protected abstract doBatch(): Promise<boolean>

  start(interval = this.interval): void {
    this.timer = setInterval(this.notify, interval)
    this.notify()
  }

  async stop(): Promise<void> {
    this.stopped = true
    clearInterval(this.timer)
    await this.running
  }

  /** There is something to do. It does not wait for it. */
  readonly notify = (): void => {
    if (this.stopped) return
    if (this.running) {
      this.runAgain = true
      return
    }
    this.running = this.doAll()
      .catch((err: unknown) => this.logger.error({ err }, `The ${this.name} failed`))
      .finally(() => {
        this.running = undefined
        if (this.runAgain) {
          this.runAgain = false
          this.notify()
        }
      })
  }

  /** Does everything that is due and waits for it, including work in progress. */
  async drain(): Promise<void> {
    this.notify()
    while (this.running) await this.running
  }

  private async doAll(): Promise<void> {
    while (!this.stopped && (await this.doBatch())) {
      // Keep going with the next batch.
    }
  }
}

/** Longer after each failure, and not all at the same time. */
export const backoff = (attempts: number, base: number, max: number): number =>
  Math.min(base * 2 ** Math.min(attempts, 12), max) * (0.5 + Math.random())
