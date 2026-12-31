/** What the evaluations spent with the AI, in all, on this computer. The owner allowed 5 USD in total: it never resets. */
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { pino } from 'pino'
import { OpenAi } from '../src/adapters/ai/openai.ts'
import { OpenAiTranscriber } from '../src/adapters/ai/openai-transcriber.ts'
import { priceOf } from '../src/adapters/ai/prices.ts'
import { Ai } from '../src/application/ai.ts'
import type { AiCallRepository } from '../src/application/ports.ts'
import { readConfig } from '../src/config.ts'

const TOTAL = 5
/** Ignored by git. Don't delete it: it is the only record of what was spent. */
const FILE = join(import.meta.dirname, '.cache', 'ai-ledger.jsonl')

interface Line {
  id: string
  cost: number
}

/** The last line of each call is the one that counts. */
export function spent(): number {
  if (!existsSync(FILE)) return 0
  const lines = readFileSync(FILE, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Line)
  return [...new Map(lines.map(({ id, cost }) => [id, cost])).values()].reduce((sum, cost) => sum + cost, 0)
}

const write = (line: object) => {
  mkdirSync(join(FILE, '..'), { recursive: true })
  appendFileSync(FILE, `${JSON.stringify(line)}\n`)
}

export const ledger: AiCallRepository = {
  async start({ purpose, model, cost, at }) {
    if (spent() + cost > TOTAL) return null
    const id = randomUUID()
    write({ id, purpose, model, cost, at })
    return id
  },
  async finish(id, { usage, cost, durationMs }) {
    write({ id, cost, durationMs, ...usage })
  },
}

/** The AI of `.env`, with this budget. */
export function realAi(): Ai {
  const env = parseEnv(readFileSync(join(import.meta.dirname, '..', '.env'), 'utf8'))
  const model = env.AI_PROVIDER_DEFAULT_MODEL!
  const price = priceOf(model)
  if (!env.AI_PROVIDER_API_KEY || !price) throw new Error('.env needs AI_PROVIDER_API_KEY and a model with a known price')
  const config = readConfig({ ...env, DATABASE_URL: 'none', CODE_SECRET: 'x'.repeat(32) })
  const transcriber = new OpenAiTranscriber(config.AI_TRANSCRIPTION_URL, env.AI_PROVIDER_API_KEY, config.AI_TRANSCRIPTION_MODEL, config.AI_TRANSCRIPTION_PRICE)
  return new Ai(new OpenAi(env.AI_PROVIDER_API_URL || 'https://api.openai.com/v1/chat/completions', env.AI_PROVIDER_API_KEY, model, price), ledger, TOTAL, pino({ level: 'error' }), undefined, transcriber)
}
