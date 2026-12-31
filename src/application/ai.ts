import type { AiCallRepository, AiPrice, AiProvider, AiReply, AiRequest, AiUsage, Clock, Logger } from './ports.ts'
import { errorType } from './intents.ts'

/** `usage`: what it cost anyway. Null if it is not known. */
export class AiError extends Error {
  override readonly name: string = 'AiError'
  constructor(
    message: string,
    /** The same request can work later. */
    readonly canRetry: boolean,
    readonly usage: AiUsage | null = null,
  ) {
    super(message)
  }
}

export class NoBudget extends AiError {
  override readonly name = 'NoBudget'
  constructor() {
    super('There is no budget left', false, { inputTokens: 0, cachedTokens: 0, outputTokens: 0 })
  }
}

export const costOf = ({ inputTokens, cachedTokens, outputTokens }: AiUsage, price: AiPrice): number =>
  ((inputTokens - cachedTokens) * price.input + cachedTokens * price.cached + outputTokens * price.output) / 1_000_000

/** The most it can cost. A token is hardly ever less than two characters in these languages. */
function mostItCosts({ instructions, messages, output, maxOutputTokens }: AiRequest, price: AiPrice): number {
  const characters = JSON.stringify([instructions, messages, output]).length
  return costOf({ inputTokens: Math.ceil(characters / 2) + 100, cachedTokens: 0, outputTokens: maxOutputTokens }, price)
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
  ) {}

  get model(): string {
    return this.provider.model
  }

  async ask(purpose: string, userId: string | null, request: AiRequest): Promise<AiReply> {
    const { model, price } = this.provider
    const now = this.clock()
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth()))
    const most = mostItCosts(request, price)
    const id = await this.calls.start({ purpose, userId, model, cost: most, at: now }, this.budget, month)
    if (id === null) {
      this.logger.error({ purpose, budget: this.budget }, 'The AI was not used: there is no budget left')
      throw new NoBudget()
    }
    const start = performance.now()
    const took = () => Math.round(performance.now() - start)
    try {
      const reply = await this.provider.reply(request)
      await this.calls.finish(id, { status: 'done', usage: reply.usage, cost: costOf(reply.usage, price), durationMs: took() })
      return reply
    } catch (err) {
      const usage = err instanceof AiError ? err.usage : null
      // Without knowing it, the most it could be.
      await this.calls.finish(id, { status: 'failed', usage, cost: usage ? costOf(usage, price) : most, durationMs: took() })
      this.logger.error({ purpose, model, error: errorType(err) }, 'The AI failed')
      throw err
    }
  }
}
