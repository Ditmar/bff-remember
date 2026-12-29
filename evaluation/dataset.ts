/** The labelled phrases of the pilot: what they look like, where they are and how they are divided. */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

/** Chosen before the phrases were divided. Another seed gives another division. */
export const SEED = 'recuerda-20261228'
export const DATA = join(import.meta.dirname, 'data')

export const languages = ['es', 'en'] as const
export const intents = ['CREATE_CONTACT', 'CREATE_CHECKLIST', 'GENERAL_MEMORY'] as const
export type Intent = (typeof intents)[number]

/** Families of each challenge, and phrases of each language, that go to each split. */
export const splits = {
  train: { families: 4, phrases: 20 },
  validation: { families: 1, phrases: 5 },
  test: { families: 1, phrases: 5 },
} as const
export type Split = keyof typeof splits
export const splitNames = Object.keys(splits) as Split[]

/** What makes a phrase difficult. Each split gets the same share of each one. */
export const challenges = {
  CREATE_CONTACT: ['statement', 'spoken-phone', 'name-or-format', 'distractor'],
  CREATE_CHECKLIST: ['statement', 'unpunctuated', 'quantities', 'distractor'],
  GENERAL_MEMORY: ['like-contact', 'question', 'like-checklist', 'everyday'],
} as const satisfies Record<Intent, readonly string[]>

export const example = z.strictObject({
  id: z.string().regex(/^(contact|checklist|general)-\d{2}-(es|en)-[a-z]$/),
  /** The same meaning in other words or in the other language. A family is never divided. */
  family: z.string().regex(/^(contact|checklist|general)-\d{2}$/),
  language: z.enum(languages),
  intent: z.enum(intents),
  challenge: z.enum(Object.values(challenges).flat() as [string, ...string[]]),
  text: z.string(),
  /** The exact words of the text, with JavaScript positions, as in the contract. */
  entities: z.array(
    z.strictObject({
      type: z.enum(['person', 'phone', 'item']),
      text: z.string().min(1).max(120),
      start: z.int().min(0),
      end: z.int().min(1),
    }),
  ),
  /** Only the digits of the phone, also when it was dictated in words. Null when there is none. */
  phone: z.string().regex(/^\d{7,15}$/).nullable(),
})
export type Example = z.infer<typeof example>

export function readLines(split: Split, directory = DATA): unknown[] {
  const lines = readFileSync(join(directory, `${split}.jsonl`), 'utf8').split('\n')
  return lines.filter(Boolean).map((line) => JSON.parse(line))
}

export const readSplit = (split: Split, directory = DATA): Example[] =>
  readLines(split, directory).map((line) => example.parse(line))

export function writeSplit(split: Split, examples: Example[], directory = DATA): void {
  const lines = [...examples].sort((a, b) => (a.id < b.id ? -1 : 1)).map((each) => `${JSON.stringify(each)}\n`)
  writeFileSync(join(directory, `${split}.jsonl`), lines.join(''))
}

/** Divides whole families, separately for each challenge. It depends only on the seed and the family names. */
export function assignSplits(examples: Example[], seed = SEED): Map<string, Split> {
  const groups = new Map<string, Set<string>>()
  for (const { intent, challenge, family } of examples) {
    const key = `${intent}/${challenge}`
    groups.set(key, (groups.get(key) ?? new Set()).add(family))
  }
  const rank = (family: string) => createHash('sha256').update(`${seed}:${family}`).digest('hex')
  const assigned = new Map<string, Split>()
  for (const families of groups.values()) {
    const shuffled = [...families].sort((a, b) => (rank(a) < rank(b) ? -1 : 1))
    for (const split of splitNames) {
      for (const family of shuffled.splice(0, splits[split].families)) assigned.set(family, split)
    }
    if (shuffled.length) throw new Error(`Too many families: ${shuffled.join(', ')}`)
  }
  return assigned
}
