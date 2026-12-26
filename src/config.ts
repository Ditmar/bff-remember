import { z } from 'zod'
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
    VOYAGE_MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(0.35),
    SEARCH_LANGUAGE: z.enum(['english', 'spanish']).default('english'),
    EMAIL: z.enum(['console', 'smtp', 'none']).default('console'),
    SMTP_URL: optional,
    EMAIL_FROM: optional,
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
    // Login codes must not end up in production logs.
    reject(c.APP_ENV === 'production' && c.EMAIL === 'console', 'EMAIL', 'Use smtp in production, or none if the server cannot send email')
    reject(c.APP_ENV === 'production' && c.EMBEDDINGS === 'local', 'EMBEDDINGS', 'Use voyage in production')
  })

export type Config = z.output<typeof schema> & { flags: Partial<FlagValues> }

export function readConfig(env: Record<string, string | undefined>): Config {
  const parsed = schema.safeParse(env)
  if (!parsed.success) throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`)
  return { ...parsed.data, flags: readFlags(env) }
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
