/**
 * Measures how the rules separate the items of a list, with phrases written before changing them.
 *   npx tsx evaluation/lists.ts             the phrases used to improve the rules, with every failure
 *   npx tsx evaluation/lists.ts --second    a harder round, also used to improve them
 *   npx tsx evaluation/lists.ts --held-out  the ones kept apart: only the ids, to not learn from them
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { classify, RULES_VERSION } from '../src/domain/intents/classify.ts'
import { languages } from './dataset.ts'

const phrase = z.strictObject({
  id: z.string(),
  language: z.enum(languages),
  challenge: z.enum(['commas', 'unpunctuated', 'lines', 'quantities', 'and-inside', 'tasks', 'date', 'no-list']),
  text: z.string(),
  /** The exact items, in order, labelled as datos.md says. Null when no list should be proposed. */
  items: z.array(z.string().min(1).max(120)).min(2).max(50).nullable(),
})

export const readLists = (name: 'tuning' | 'second' | 'held-out') =>
  readFileSync(join(import.meta.dirname, 'lists', `${name}.jsonl`), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => phrase.parse(JSON.parse(line)))

if (process.argv[1] === import.meta.filename) {
  const name = process.argv[2] === '--held-out' ? 'held-out' : process.argv[2] === '--second' ? 'second' : 'tuning'
  const rows = readLists(name).map((each) => {
    const { intent, reason, entities } = classify(each.text, each.language)
    const found = intent === 'CREATE_CHECKLIST' ? entities.map(({ text }) => text) : null
    const result = JSON.stringify(found) === JSON.stringify(each.items) ? 'exact' : found ? 'wrong' : 'not proposed'
    return { ...each, found, reason, result }
  })
  const lists = rows.filter(({ items }) => items)
  const others = rows.filter(({ items }) => !items)
  const count = (some: typeof rows, result: string) => some.filter((row) => row.result === result).length
  const summary = (some: typeof rows) => ({
    exact: `${count(some, 'exact')}/${some.length}`,
    wrong: count(some, 'wrong'),
    'not proposed': count(some, 'not proposed'),
  })
  console.log(`${RULES_VERSION}, ${name}`)
  console.table({
    'all lists': summary(lists),
    ...Object.fromEntries(languages.map((language) => [language, summary(lists.filter((row) => row.language === language))])),
    ...Object.fromEntries([...new Set(lists.map((row) => row.challenge))].map((each) => [each, summary(lists.filter((row) => row.challenge === each))])),
  })
  console.log(`Lists proposed for notes that aren't one: ${count(others, 'wrong')}/${others.length}`)
  for (const row of rows.filter(({ result }) => result !== 'exact')) {
    console.log(name === 'held-out' ? `${row.id}: ${row.result}` : `${row.id}: ${row.result}, ${row.reason}\n  ${JSON.stringify(row.text)}\n  ${JSON.stringify(row.found)}`)
  }
}
