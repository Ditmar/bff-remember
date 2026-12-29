/**
 * Checks the labelled phrases: npx tsx evaluation/validate.ts [directory]
 * It names the phrases by id and never prints them, so that running it doesn't reveal the test.
 */
import { newMemory } from '../src/adapters/http/schemas.ts'
import {
  assignSplits, challenges, DATA, example, intents, languages, readLines, splitNames, splits,
  type Example, type Split,
} from './dataset.ts'
import { spokenDigits } from './spoken-digits.ts'

type Row = Example & { split: Split }

/** Two phrases of different splits this similar are too close to measure anything. From 0 to 1. */
const MAX_SIMILARITY = 0.7
const prefixes = { CREATE_CONTACT: 'contact', CREATE_CHECKLIST: 'checklist', GENERAL_MEMORY: 'general' } as const

const directory = process.argv[2] ?? DATA
const problems: string[] = []
const expect = (condition: boolean, problem: string) => {
  if (!condition) problems.push(problem)
}

const rows: Row[] = []
for (const split of splitNames) {
  readLines(split, directory).forEach((line, index) => {
    const parsed = example.safeParse(line)
    if (parsed.success) rows.push({ ...parsed.data, split })
    else problems.push(`${split}.jsonl:${index + 1}: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`)
  })
}

checkCounts()
rows.forEach(checkRow)
checkFamilies()
checkRepetition()
const closest = checkSimilarity()
report()

function checkCounts() {
  for (const intent of intents) {
    for (const language of languages) {
      for (const split of splitNames) {
        const found = rows.filter((r) => r.intent === intent && r.language === language && r.split === split).length
        const wanted = splits[split].phrases
        expect(found === wanted, `${intent}/${language}/${split}: ${found} phrases instead of ${wanted}`)
      }
    }
  }
}

function checkRow({ id, family, language, intent, challenge, text, entities, phone }: Row) {
  expect(id.startsWith(`${family}-${language}-`), `${id}: the id doesn't match its family and language`)
  expect(family.startsWith(prefixes[intent]), `${id}: the family doesn't match the intent`)
  expect((challenges[intent] as readonly string[]).includes(challenge), `${id}: ${challenge} isn't used with ${intent}`)
  const saved = newMemory.safeParse({ text, language })
  expect(saved.success && saved.data.text === text, `${id}: the API would reject or change the text`)

  let last = 0
  for (const { type, text: words, start, end } of entities) {
    expect(text.slice(start, end) === words, `${id}: wrong position of ${type}`)
    expect(words === words.trim(), `${id}: spaces around ${type}`)
    expect(start >= last, `${id}: entities overlap or are out of order`)
    expect(!/[\p{L}\p{N}]/u.test(text[start - 1] ?? '') && !/[\p{L}\p{N}]/u.test(text[end] ?? ''), `${id}: ${type} cuts a word`)
    last = end
  }

  const types = entities.map(({ type }) => type).sort().join()
  if (intent === 'CREATE_CONTACT') {
    expect(types === 'person,phone', `${id}: a contact needs one person and one phone`)
    const spoken = entities.find(({ type }) => type === 'phone')?.text ?? ''
    const dialled = /\d/.test(spoken) ? spoken.replace(/\D/g, '') : spokenDigits(spoken)
    expect(dialled !== null && dialled === phone, `${id}: phone isn't what the text says`)
  } else {
    expect(phone === null, `${id}: only contacts have a phone`)
    if (intent === 'GENERAL_MEMORY') expect(types === '', `${id}: a general memory has no entities`)
    else expect(/^item(,item){1,49}$/.test(types), `${id}: a checklist needs from 2 to 50 items`)
  }
}

function checkFamilies() {
  for (const [family, members] of Map.groupBy(rows, (r) => r.family)) {
    const same = (key: 'split' | 'intent' | 'challenge') => new Set(members.map((m) => m[key])).size === 1
    expect(same('split'), `${family}: in more than one split`)
    expect(same('intent') && same('challenge'), `${family}: with different labels`)
    expect(languages.every((l) => members.some((m) => m.language === l)), `${family}: not in both languages`)
  }
  try {
    const assigned = assignSplits(rows)
    for (const { id, family, split } of rows) expect(assigned.get(family) === split, `${id}: not where the seed puts it`)
  } catch (error) {
    problems.push(String(error))
  }
}

function checkRepetition() {
  repeated('id', (r) => [r.id])
  repeated('text', (r) => [plain(r.text)])
  // The same sentence with only the names, numbers or items changed.
  repeated('sentence', (r) => (r.entities.length ? [`${r.language} ${masked(r)}`] : []), true)
  repeated('number', (r) => [...new Set([...longNumbers(r.text), ...(r.phone ? [r.phone] : [])])], true)
  repeated('person', (r) => r.entities.filter((e) => e.type === 'person').map((e) => plain(e.text)), true)
}

function repeated(what: string, keysOf: (row: Row) => string[], allowedInFamily = false) {
  const seen = new Map<string, Row>()
  for (const row of rows) {
    for (const key of keysOf(row)) {
      const other = seen.get(key)
      if (other && !(allowedInFamily && other.family === row.family)) problems.push(`${row.id}: same ${what} as ${other.id}`)
      seen.set(key, row)
    }
  }
}

function checkSimilarity() {
  const best = { score: 0, ids: '' }
  rows.forEach((a, index) => {
    for (const b of rows.slice(index + 1)) {
      if (a.split === b.split || a.language !== b.language) continue
      const score = similarity(plain(a.text), plain(b.text))
      expect(score < MAX_SIMILARITY, `${a.id} and ${b.id}: too similar, ${score.toFixed(2)}`)
      if (score > best.score) Object.assign(best, { score, ids: `${a.id}, ${b.id}` })
    }
  })
  return best
}

/** Phones, bookings, accounts… of seven digits or more, without spaces or signs. */
function longNumbers(text: string): string[] {
  const written = text.match(/\d[\d ().-]{5,}\d/g) ?? []
  return written.map((number) => number.replace(/\D/g, '')).filter((number) => number.length >= 7)
}

/** Without capitals, accents or punctuation. */
function plain(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}#]+/gu, ' ').trim()
}

function masked({ text, entities }: Example): string {
  return plain(entities.toReversed().reduce((all, { start, end }) => `${all.slice(0, start)}#${all.slice(end)}`, text))
}

/** Dice coefficient of the groups of three letters. */
function similarity(a: string, b: string): number {
  const groups = (text: string) => new Set(Array.from({ length: text.length + 2 }, (_, i) => `  ${text}  `.slice(i, i + 3)))
  const [first, second] = [groups(a), groups(b)]
  const shared = [...first].filter((group) => second.has(group)).length
  return (2 * shared) / (first.size + second.size)
}

function report() {
  const share = (some: Row[], test: (row: Row) => boolean) => `${some.filter(test).length}/${some.length}`
  for (const intent of intents) {
    console.log(`\n${intent}`)
    console.table(
      Object.fromEntries(
        splitNames.map((split) => {
          const some = rows.filter((r) => r.intent === intent && r.split === split)
          return [
            split,
            {
              es: some.filter((r) => r.language === 'es').length,
              en: some.filter((r) => r.language === 'en').length,
              families: new Set(some.map((r) => r.family)).size,
              words: (some.reduce((sum, r) => sum + r.text.split(/\s+/).length, 0) / some.length).toFixed(1),
              unpunctuated: share(some, (r) => !/[.,:;¿?()\n→]/.test(r.text)),
              withDigits: share(some, (r) => /\d/.test(r.text)),
            },
          ]
        }),
      ),
    )
  }
  console.log(`\nClosest phrases of different splits: ${closest.score.toFixed(2)} (${closest.ids}). Limit: ${MAX_SIMILARITY}`)
  if (problems.length) {
    console.error(`\n${problems.length} problems\n${problems.join('\n')}`)
    process.exitCode = 1
  } else {
    console.log(`\n${rows.length} phrases in ${new Set(rows.map((r) => r.family)).size} families, no problems`)
  }
}
