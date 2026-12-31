import type { AiPrice } from '../../application/ports.ts'

/** USD per million tokens. https://platform.openai.com/docs/pricing, read on 2026-12-30. */
const prices: Record<string, AiPrice> = {
  'gpt-6-luna': { input: 0.1, cached: 0.01, output: 0.5 },
}

export const priceOf = (model: string): AiPrice | null => prices[model] ?? null
