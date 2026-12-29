/**
 * Measures the rules with the labelled phrases. It names them by id and never prints them.
 *   npx tsx evaluation/evaluate.ts            train and validation
 *   npx tsx evaluation/evaluate.ts --freeze   writes down the hash of the rules, before the test
 *   npx tsx evaluation/evaluate.ts --test     the test, only with the rules that were frozen
 *   node --expose-gc --import tsx evaluation/evaluate.ts --cost   time, memory and size
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA, intents, languages, readSplit, type Example, type Intent, type Split } from './dataset.ts'

const RULES = join(import.meta.dirname, '..', 'src', 'domain', 'intents')
const FROZEN = join(import.meta.dirname, 'frozen.json')

const heapBefore = memory()
const { classify, RULES_VERSION } = await import('../src/domain/intents/classify.ts')
const heapOfRules = memory() - heapBefore

const sha256 = (content: string | Buffer) => createHash('sha256').update(content).digest('hex')

/** What decides a result: every file of the rules and the phrases they are measured with. */
function fingerprint() {
  const files = Object.fromEntries(readdirSync(RULES).sort().map((file) => [file, sha256(readFileSync(join(RULES, file)))]))
  const data = Object.fromEntries((['train', 'validation', 'test'] as const).map((split) => [split, sha256(readFileSync(join(DATA, `${split}.jsonl`)))]))
  return { version: RULES_VERSION, rules: sha256(JSON.stringify(files)), files, data }
}

const option = process.argv[2]
if (option === '--freeze') {
  writeFileSync(FROZEN, `${JSON.stringify(fingerprint(), null, 2)}\n`)
  console.log(`Frozen: ${fingerprint().rules}`)
} else if (option === '--test') {
  if (readFileSync(FROZEN, 'utf8') !== `${JSON.stringify(fingerprint(), null, 2)}\n`) throw new Error('The rules or the data changed after freezing them.')
  measure('test')
} else if (option === '--cost') {
  cost()
} else {
  measure('train')
  measure('validation')
}

function measure(split: Split) {
  const rows = readSplit(split).map((example) => ({ example, result: classify(example.text, example.language) }))
  type Row = (typeof rows)[number]
  const count = (some: Row[], test: (row: Row) => boolean) => some.filter(test).length
  const share = (part: number, whole: number) => `${part}/${whole}${whole ? ` = ${(part / whole).toFixed(3)}` : ''}`

  console.log(`\n== ${split}: ${rows.length} phrases`)
  for (const [name, some] of [['both languages', rows], ...languages.map((l) => [l, rows.filter((r) => r.example.language === l)])] as [string, Row[]][]) {
    console.log(`\n${name}: rows are the labels, columns the answers`)
    console.table(
      Object.fromEntries(intents.map((label) => [label, Object.fromEntries([...intents, null].map((answer) =>
        [String(answer), count(some, (r) => r.example.intent === label && r.result.intent === answer)]))])),
    )
    const scores = intents.map((intent) => scoresOf(some, intent))
    console.table(Object.fromEntries(scores.map((s) => [s.intent, {
      precision: share(s.hits, s.answers), recall: share(s.hits, s.labels), f1: s.f1.toFixed(3),
    }])))
    console.log(`Macro F1: ${(scores.reduce((sum, { f1 }) => sum + f1, 0) / scores.length).toFixed(3)}`)
    console.log(`Accuracy: ${share(count(some, (r) => r.example.intent === r.result.intent), some.length)}`)
    console.log(`Abstentions: ${share(count(some, (r) => r.result.intent === null), some.length)}`)
    console.log(`False contacts: ${share(count(some, (r) => isFalseContact(r.example, r.result.intent)), count(some, (r) => r.example.intent !== 'CREATE_CONTACT'))}`)
    const proposed = some.filter((r) => r.example.intent !== 'GENERAL_MEMORY' && r.example.intent === r.result.intent)
    console.log(`Right proposals with every entity and phone exact: ${share(count(proposed, hasSameEntities), proposed.length)}`)
  }
  const failed = rows.filter((r) => r.example.intent !== r.result.intent)
  console.log(`\nWrong intent: ${failed.length ? '' : 'none'}`)
  for (const { example, result } of failed) console.log(`  ${example.id} (${example.challenge}): ${example.intent} → ${result.intent}, ${result.reason}`)
  const inexact = rows.filter((r) => r.example.intent === r.result.intent && !hasSameEntities(r))
  console.log(`Right intent, other entities: ${inexact.map((r) => r.example.id).join(', ') || 'none'}`)

  function hasSameEntities({ example, result }: Row) {
    return JSON.stringify(example.entities) === JSON.stringify(result.entities) && example.phone === result.phone
  }
  /** An abstention is neither a right nor a wrong answer: it only lowers the recall. */
  function scoresOf(some: Row[], intent: Intent) {
    const hits = count(some, (r) => r.example.intent === intent && r.result.intent === intent)
    const answers = count(some, (r) => r.result.intent === intent)
    const labels = count(some, (r) => r.example.intent === intent)
    return { intent, hits, answers, labels, f1: hits ? (2 * hits) / (answers + labels) : 0 }
  }
}

function isFalseContact({ intent }: Example, answer: Intent | null) {
  return answer === 'CREATE_CONTACT' && intent !== 'CREATE_CONTACT'
}

function memory(): number {
  globalThis.gc?.()
  return process.memoryUsage().heapUsed
}

function cost() {
  const examples = [...readSplit('train'), ...readSplit('validation')]
  const time = (text: string, language: string) => {
    const began = performance.now()
    classify(text, language)
    return performance.now() - began
  }
  const summary = (times: number[]) => {
    const sorted = times.toSorted((a, b) => a - b)
    const at = (part: number) => `${sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))]!.toFixed(3)} ms`
    return { median: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1), times: sorted.length }
  }
  const first = time(examples[0]!.text, examples[0]!.language)
  const run = () => examples.map(({ text, language }) => time(text, language))
  for (let round = 0; round < 20; round++) run()
  const long = (language: string) => {
    const joined = examples.filter((each) => each.language === language).map(({ text }) => text).join('. ')
    return joined.repeat(5).slice(0, 4000)
  }
  console.log(`First call of the process: ${first.toFixed(3)} ms`)
  console.table({
    'one phrase': summary(Array.from({ length: 50 }, run).flat()),
    '4000 characters': summary(Array.from({ length: 200 }, () => languages.map((each) => time(long(each), each))).flat()),
  })
  console.log(globalThis.gc ? `Memory of the loaded rules: ${Math.round(heapOfRules / 1024)} KB of heap` : 'Memory: run it with --expose-gc')
  const bytes = readdirSync(RULES).reduce((sum, file) => sum + readFileSync(join(RULES, file)).length, 0)
  console.log(`Size of the rules: ${(bytes / 1024).toFixed(1)} KB of TypeScript in ${readdirSync(RULES).length} files, no artifact`)
}
