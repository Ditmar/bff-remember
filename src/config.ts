import { z } from 'zod'
import { priceOf } from './adapters/ai/prices.ts'
import { flagNames, type FlagValues, variableOf } from './domain/flags.ts'

const optional = z
  .string()
  .optional()
  .transform((v) => v || undefined)

const schema = z
  .object({
    APP_ENV: z.enum(['development', 'production']).default('development'),
    PORT: z.coerce.number().int().default(3333),
    DATABASE_URL: z.string().min(1),
    CODE_SECRET: z.string().min(32, 'Use at least 32 characters: openssl rand -hex 32'),
    EMBEDDINGS: z.enum(['local', 'voyage']).default('local'),
    VOYAGE_API_KEY: optional,
    VOYAGE_MODEL: z.string().default('voyage-4'),
    VOYAGE_MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(0.38),
    SEARCH_LANGUAGE: z.enum(['english', 'spanish']).default('english'),
    EMAIL: z.enum(['console', 'smtp', 'none']).default('console'),
    SMTP_URL: optional,
    EMAIL_FROM: optional,
    PHOTOS_ENDPOINT: z.url().optional().or(z.literal('').transform(() => undefined)),
    PHOTOS_BUCKET: optional,
    PHOTOS_ACCESS_KEY_ID: optional,
    PHOTOS_SECRET_ACCESS_KEY: optional,
    PHOTOS_REGION: z.string().default('auto'),
    // `openai`: any AI with its "chat completions" API.
    AI_PROVIDER: z.enum(['openai', 'anthropic']).default('openai'),
    AI_PROVIDER_API_URL: z.url().optional().or(z.literal('').transform(() => undefined)),
    AI_PROVIDER_API_KEY: optional,
    AI_PROVIDER_DEFAULT_MODEL: z.string().default('gpt-6-luna'),
    AI_TRANSCRIPTION_URL: z.url().default('https://api.openai.com/v1/audio/transcriptions'),
    AI_TRANSCRIPTION_MODEL: z.string().default('gpt-transcribe'),
    // USD per minute. https://developers.openai.com/api/docs/models/gpt-transcribe, read on 2026-12-30.
    AI_TRANSCRIPTION_PRICE: z.coerce.number().positive().default(0.0045),
    // What the agent can use for each message, at most.
    AGENT_MAX_STEPS: z.coerce.number().int().min(1).max(20).default(8),
    AGENT_MAX_TOOL_CALLS: z.coerce.number().int().min(1).max(50).default(14),
    AGENT_TIMEOUT_SECONDS: z.coerce.number().int().min(5).max(300).default(60),
    AGENT_TASK_BUDGET_USD: z.coerce.number().min(0).default(0.02),
    // What goes with each new message, and how long a conversation is kept.
    CHAT_CONTEXT_MESSAGES: z.coerce.number().int().min(0).max(30).default(8),
    CHAT_CONTEXT_MINUTES: z.coerce.number().int().min(1).max(1_440).default(60),
    CHAT_RETENTION_DAYS: z.coerce.number().int().min(1).max(3_650).default(90),
    PUSH: z.enum(['none', 'expo']).default('none'),
    EXPO_ACCESS_TOKEN: optional,
    // Of a PDF or an audio.
    DOCUMENT_MAX_MB: z.coerce.number().int().min(1).max(25).default(10),
    DOCUMENT_MAX_PAGES: z.coerce.number().int().min(1).default(30),
    DOCUMENT_MAX_SECONDS: z.coerce.number().int().min(1).default(300),
    AI_MONTHLY_BUDGET_USD: z.coerce.number().min(0).default(5),
    // USD per million tokens: input, cached input and output. Only for a model that is not in src/adapters/ai/prices.ts.
    AI_PRICE: z
      .string()
      .optional()
      .transform((v) => (v ? v.split(',').map(Number) : undefined))
      .refine((v) => !v || (v.length === 3 && v.every((n) => n >= 0)), 'Write three prices: 0.10,0.01,0.50'),
    WEB_ORIGINS: z
      .string()
      .default('')
      .transform((v) => v.split(',').map((o) => o.trim()).filter(Boolean)),
    TRUSTED_PROXIES: z.coerce.number().int().min(0).default(0),
  })
  .superRefine((c, ctx) => {
    const reject = (when: boolean, field: string, message: string) => {
      if (when) ctx.addIssue({ code: 'custom', path: [field], message })
    }
    reject(c.EMBEDDINGS === 'voyage' && !c.VOYAGE_API_KEY, 'VOYAGE_API_KEY', 'The Voyage key is missing')
    reject(c.EMAIL === 'smtp' && !c.SMTP_URL, 'SMTP_URL', 'The SMTP server is missing')
    reject(c.EMAIL === 'smtp' && !c.EMAIL_FROM, 'EMAIL_FROM', 'The sender is missing')
    const photos = [c.PHOTOS_ENDPOINT, c.PHOTOS_BUCKET, c.PHOTOS_ACCESS_KEY_ID, c.PHOTOS_SECRET_ACCESS_KEY]
    reject(photos.some(Boolean) && !photos.every(Boolean), 'PHOTOS_BUCKET', 'Set all four PHOTOS_ variables, or none')
    reject(
      c.PHOTOS_ENDPOINT !== undefined && new URL(c.PHOTOS_ENDPOINT).pathname !== '/',
      'PHOTOS_ENDPOINT',
      'Leave the bucket out of it: https://<account id>.r2.cloudflarestorage.com, and the bucket in PHOTOS_BUCKET',
    )
    reject(
      c.AI_PROVIDER_API_KEY !== undefined && !c.AI_PRICE && !priceOf(c.AI_PROVIDER_DEFAULT_MODEL),
      'AI_PRICE',
      'The price of that model is not known, and without it there is no budget',
    )
    // Login codes must not end up in production logs.
    reject(c.APP_ENV === 'production' && c.EMAIL === 'console', 'EMAIL', 'Use smtp in production, or none if the server cannot send email')
    reject(c.APP_ENV === 'production' && c.EMBEDDINGS === 'local', 'EMBEDDINGS', 'Use voyage in production')
  })

export type Config = z.output<typeof schema> & { flags: Partial<FlagValues> }

export function readConfig(env: Record<string, string | undefined>): Config {
  const parsed = schema.safeParse(env)
  if (!parsed.success) throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`)
  const flags = readFlags(env)
  if (flags.photos && !parsed.data.PHOTOS_BUCKET) {
    throw new Error('Invalid configuration:\nFLAG_PHOTOS is on, but there is no photo storage: set the PHOTOS_ variables')
  }
  return { ...parsed.data, flags }
}

/** The flags fixed with variables such as FLAG_EMAIL_VERIFICATION=off. They win over the database. */
export function readFlags(env: Record<string, string | undefined>): Partial<FlagValues> {
  const fixed: Partial<FlagValues> = {}
  for (const flag of flagNames) {
    const value = env[variableOf(flag)]?.trim().toLowerCase()
    if (!value) continue
    if (value !== 'on' && value !== 'off') throw new Error(`Invalid configuration:\n${variableOf(flag)} must be on or off`)
    fixed[flag] = value === 'on'
  }
  // A misspelled name would leave the flag as it was, without anyone noticing.
  const known = flagNames.map(variableOf)
  const unknown = Object.keys(env).find((name) => name.startsWith('FLAG_') && !known.includes(name))
  if (unknown) throw new Error(`Invalid configuration:\n${unknown} is not a flag. Choose one of: ${known.join(', ')}`)
  return fixed
}
