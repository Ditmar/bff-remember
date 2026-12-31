import type { AiPrice } from '../../application/ports.ts'

/**
 * USD per million tokens. https://platform.openai.com/docs/pricing, read on 2026-12-30, and
 * https://platform.claude.com/docs/en/about-claude/pricing, from a copy of 2026-12-10. Haiku costs more
 * from 100,000 tokens in one call, that nothing here reaches.
 */
const prices: Record<string, AiPrice> = {
  'gpt-6-luna': { input: 0.1, cached: 0.01, output: 0.5 },
  'claude-haiku-5-5': { input: 0.1, cached: 0.01, output: 0.5 },
  'claude-sonnet-5-6': { input: 2, cached: 0.1, output: 10 },
  'claude-opus-5-6': { input: 4, cached: 0.2, output: 20 },
}

export const priceOf = (model: string): AiPrice | null => prices[model] ?? null
