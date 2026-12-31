/**
 * Measures what is read in a note, as the server does it: the rules first, and the AI for the rest. It costs money,
 * a small part of a cent, and stops at the limit of ../ai-ledger.ts. The notes are invented.
 *   npx tsx evaluation/reading/measure.ts --spend             the notes used to write the instructions, one by one
 *   npx tsx evaluation/reading/measure.ts --spend --held-out  the ones kept apart: only the totals
 */
import { parseArgs } from 'node:util'
import { factsFrom, parseAnswer, PROMPT, requestFor, RULES } from '../../src/application/reader.ts'
import { readLoans } from '../../src/domain/loans.ts'
import { realAi, spent } from '../ai-ledger.ts'
import { heldOut, type Phrase, tuning } from './phrases.ts'

const { values } = parseArgs({ options: { spend: { type: 'boolean', default: false }, 'held-out': { type: 'boolean', default: false } } })
if (!values.spend) throw new Error('It calls the AI, and that costs money: add --spend')

const phrases = values['held-out'] ? heldOut : tuning
const before = spent()
const ai = realAi()
const createdAt = new Date('2026-12-30T15:00:00Z')
const withoutArticle = (text: string) => text.toLowerCase().replace(/^(?:el|la|los|las|un|una|unos|unas|mi|su|the|a|an|my|his|her|their) /, '')

async function read({ text, language }: Phrase) {
  const start = performance.now()
  const loans = readLoans(text, language)
  const given = loans
    ? { facts: [], loans: loans.map((loan) => ({ ...loan, quote: text })) }
    : parseAnswer((await ai.ask('evaluation', null, requestFor({ text, createdAt }))).text)
  const facts = factsFrom(text, given, loans ? RULES : PROMPT)
  const found = facts.map(({ kind, value, data }) => (data ? `${data.event} ${withoutArticle(data.thing)} > ${data.person}` : `${kind} ${value}`))
  return { found, byRules: loans !== null, ms: performance.now() - start }
}

const results: (Phrase & Partial<Awaited<ReturnType<typeof read>>>)[] = []
for (let i = 0; i < phrases.length; i += 10) {
  results.push(...(await Promise.all(phrases.slice(i, i + 10).map(async (phrase) => ({ ...phrase, ...(await read(phrase).catch(() => ({}))) })))))
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const rows = (['es', 'en'] as const).map((language) => {
  const some = results.filter((r) => r.language === language)
  const right = some.map((r) => r.expected.filter((e) => r.found?.some((f) => same(e, f))).length)
  const extra = some.map((r) => (r.found ?? []).filter((f) => !r.expected.some((e) => same(e, f))).length)
  const sum = (all: number[]) => all.reduce((a, b) => a + b, 0)
  const none = some.filter((r) => r.expected.length === 0)
  return {
    language, notes: some.length, failed: some.filter((r) => !r.found).length, byRules: some.filter((r) => r.byRules).length,
    found: `${sum(right)}/${sum(some.map((r) => r.expected.length))}`, extra: sum(extra),
    'whole note right': some.filter((r, i) => r.found && right[i] === r.expected.length && extra[i] === 0).length,
    'nothing when there is nothing': `${none.filter((r) => r.found?.length === 0).length}/${none.length}`,
  }
})
console.table(rows)
if (!values['held-out']) {
  for (const { text, expected, found } of results) {
    const [missing, extra] = [expected.filter((e) => !found?.some((f) => same(e, f))), (found ?? []).filter((f) => !expected.some((e) => same(e, f)))]
    if (missing.length || extra.length || !found) console.log(text, found ? '' : '(failed)', '\n  missing', missing, 'extra', extra)
  }
}
const asked = results.filter((r) => r.found && !r.byRules)
const cost = spent() - before
const times = asked.map((r) => r.ms!).sort((a, b) => a - b)
console.log(`AI: ${asked.length} notes, ${cost.toFixed(6)} USD, ${(cost / asked.length).toFixed(6)} each. Median ${Math.round(times[times.length >> 1]!)} ms, slowest ${Math.round(times.at(-1)!)} ms`)
console.log(`Spent in all: ${spent().toFixed(6)} of 5 USD`)
