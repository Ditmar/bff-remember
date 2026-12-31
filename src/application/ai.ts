import type { AudioType } from '../domain/document.ts'
import type { AiCallRepository, AiPrice, AiProvider, AiReply, AiRequest, AiUsage, Clock, Logger, Transcriber } from './ports.ts'
import { errorType } from './intents.ts'

/** It was not charged. */
export const FREE: AiUsage = { inputTokens: 0, cachedTokens: 0, outputTokens: 0 }

/** `usage`: what it cost anyway. Null if it is not known. */
export class AiError extends Error {
  override readonly name: string = 'AiError'
  constructor(
    message: string,
    /** The same request can work later. */
    readonly canRetry: boolean,
    readonly usage: AiUsage | null = null,
    /** What it asked to wait for, in milliseconds. */
    readonly waitMs: number | null = null,
  ) {
    super(message)
  }
}

/** Of the headers of an answer that says that there are too many. */
export function waitOf(headers: { get(name: string): string | null } | undefined): number | null {
  const [ms, seconds] = [headers?.get('retry-after-ms'), headers?.get('retry-after')].map((value) => (value ? Number(value) : NaN))
  const wait = Number.isFinite(ms) ? ms! : seconds! * 1000
  return Number.isFinite(wait) && wait >= 0 ? wait : null
}

export class NoBudget extends AiError {
  override readonly name = 'NoBudget'
  constructor() {
    super('There is no budget left', false, FREE)
  }
}

export const costOf = ({ inputTokens, cachedTokens, outputTokens }: AiUsage, price: AiPrice): number =>
  ((inputTokens - cachedTokens) * price.input + cachedTokens * price.cached + outputTokens * price.output) / 1_000_000

/** Measured: about 600 for an invoice of a page. */
const MOST_TOKENS_IN_A_PAGE = 5_000

/** The most it can cost. A token is hardly ever less than two characters in these languages. */
function mostItCosts({ instructions, messages, output, tools, maxOutputTokens }: AiRequest, price: AiPrice, thinkingTokens = 0): number {
  const characters = JSON.stringify([instructions, messages.map(({ files: _, ...message }) => message), output, tools]).length
  const pages = messages.reduce((sum, { files = [] }) => sum + files.reduce((all, file) => all + file.pages, 0), 0)
  return costOf({ inputTokens: Math.ceil(characters / 2) + 100 + pages * MOST_TOKENS_IN_A_PAGE, cachedTokens: 0, outputTokens: maxOutputTokens + thinkingTokens }, price)
}

/**
 * The only way to any AI. It asks for the budget before each call, for the most
 * that it can cost, and keeps what it cost in the end. Nothing of what was asked
 * or answered is kept or logged.
 */
export class Ai {
  constructor(
    private readonly provider: AiProvider,
    private readonly calls: AiCallRepository,
    /** In USD, for each month (UTC). */
    private readonly budget: number,
    private readonly logger: Logger,
    private readonly clock: Clock = () => new Date(),
    private readonly transcriber: Transcriber | null = null,
  ) {}

  get model(): string {
    return this.provider.model
  }

  get canTranscribe(): boolean {
    return this.transcriber !== null
  }

  costOf(usage: AiUsage): number {
    return costOf(usage, this.provider.price)
  }

  /** `task`: to know what each step of the same one cost. */
  ask(purpose: string, userId: string | null, request: AiRequest, task?: { taskId: string; step: number }): Promise<AiReply> {
    const { model, price, thinkingTokens } = this.provider
    return this.pay(purpose, userId, model, mostItCosts(request, price, thinkingTokens), async () => {
      const reply = await this.provider.reply(request)
      return { result: reply, usage: reply.usage, cost: costOf(reply.usage, price) }
    }, price, task)
  }

  /** What is said in an audio. It costs by its length. */
  transcribe(userId: string | null, bytes: Uint8Array, contentType: AudioType, seconds: number): Promise<string> {
    if (!this.transcriber) throw new Error('There is no transcriber')
    const { model, pricePerMinute } = this.transcriber
    const cost = (seconds / 60) * pricePerMinute
    return this.pay('transcribe', userId, model, cost, async () => ({
      result: await this.transcriber!.transcribe(bytes, contentType, 60_000), usage: null, cost,
    }))
  }

  private async pay<T>(
    purpose: string,
    userId: string | null,
    model: string,
    most: number,
    call: () => Promise<{ result: T; usage: AiUsage | null; cost: number }>,
    price: AiPrice = { input: 0, cached: 0, output: 0 },
    task?: { taskId: string; step: number },
  ): Promise<T> {
    const now = this.clock()
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth()))
    const id = await this.calls.start({ purpose, userId, model, cost: most, at: now, ...task }, this.budget, month)
    if (id === null) {
      this.logger.error({ purpose, budget: this.budget }, 'The AI was not used: there is no budget left')
      throw new NoBudget()
    }
    const start = performance.now()
    const took = () => Math.round(performance.now() - start)
    try {
      const { result, usage, cost } = await call()
      await this.calls.finish(id, { status: 'done', usage, cost, durationMs: took() })
      return result
    } catch (err) {
      const usage = err instanceof AiError ? err.usage : null
      // Without knowing it, the most it could be.
      await this.calls.finish(id, { status: 'failed', usage, cost: usage ? costOf(usage, price) : most, durationMs: took() })
      this.logger.error({ purpose, model, error: errorType(err) }, 'The AI failed')
      throw err
    }
  }
}
