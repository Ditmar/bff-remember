import 'dotenv/config'
import { pino } from 'pino'
import { PrismaFlags } from './adapters/persistence/prisma-flags.ts'
import { connect } from './adapters/persistence/prisma.ts'
import { Flags } from './application/flags.ts'
import { readFlags } from './config.ts'
import { type Flag, flagDefinitions, flagNames, isFlag, variableOf } from './domain/flags.ts'

/* Lists the feature flags, or changes one. See "Feature flags" in the README. */

const actions: Record<string, boolean | null> = { on: true, off: false, reset: null }
const USAGE = `Usage: flags                  lists them
       flags on <name>
       flags off <name>
       flags reset <name>     goes back to the default

Flags: ${flagNames.join(', ')}`

const url = process.env.DATABASE_URL
if (!url) fail('DATABASE_URL is missing')
const fixed = readFlags(process.env)
const change = readChange(process.argv.slice(2))
if (change && fixed[change.flag] !== undefined) {
  fail(`${variableOf(change.flag)} is set, and it wins over the database. Change that variable, or remove it to use this command.`)
}

const db = connect(url)
try {
  const repository = new PrismaFlags(db)
  if (change) await new Flags(repository, pino()).set(change.flag, change.enabled)
  // Straight from the database: if it can't be read, this must fail and not show the defaults.
  const changed = await repository.changed()
  for (const flag of flagNames) {
    const { enabled, description } = flagDefinitions[flag]
    const saved = changed.get(flag)
    const source = fixed[flag] !== undefined ? ` (set by ${variableOf(flag)})` : saved === undefined ? ' (default)' : ''
    console.log(`${(fixed[flag] ?? saved ?? enabled) ? 'on ' : 'off'}  ${flag}${source}\n     ${description}`)
  }
} finally {
  await db.$disconnect()
}

function readChange([action, name, ...rest]: string[]): { flag: Flag; enabled: boolean | null } | null {
  if (action === undefined) return null
  if (!Object.hasOwn(actions, action) || name === undefined || !isFlag(name) || rest.length > 0) fail(USAGE)
  return { flag: name, enabled: actions[action] ?? null }
}

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}
