/**
 * Measures the real search, `Search` and its repository, on an embedded Postgres with the vectors
 * that Voyage gave for these notes and questions. It never calls Voyage.
 *   npx tsx evaluation/search/measure.ts             the questions used to choose the rule, one by one
 *   npx tsx evaluation/search/measure.ts --held-out  the ones kept apart: only the totals, to not learn from them
 */
import { randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'
import { VoyageEmbeddings } from '../../src/adapters/embeddings/voyage.ts'
import { PrismaMemories } from '../../src/adapters/persistence/prisma-memories.ts'
import { connect } from '../../src/adapters/persistence/prisma.ts'
import { Search } from '../../src/application/search.ts'
import { readConfig } from '../../src/config.ts'
import { createMemory } from '../../src/domain/memory.ts'
import { startDatabase } from '../../tests/database.ts'
import { CACHE, MODEL, VectorCache } from '../embeddings.ts'
import { notes, type Question, questions } from './data.ts'

/** As many as the app asks for. */
const LIMIT = 20
const { values } = parseArgs({ options: { 'held-out': { type: 'boolean', default: false } } })
const set = values['held-out'] ? 'held-out' : 'tuning'

const documents = new VectorCache(MODEL)
const queries = new VectorCache(MODEL, CACHE, 'query')
function saved(cache: VectorCache, text: string): number[] {
  const vector = cache.read(text)
  if (!vector) throw new Error('A vector is missing in evaluation/.cache. Computing it again would cost money: see docs/recuerda/busqueda.md')
  return vector
}

/** The real one, with its limits, except that the answers are the ones it gave before. */
class SavedVoyage extends VoyageEmbeddings {
  down = false
  override async generate(texts: string[], kind: 'document' | 'query'): Promise<number[][]> {
    if (this.down) throw new Error('Voyage responded 429')
    return texts.map((text) => saved(kind === 'query' ? queries : documents, text))
  }
}

type Row = Question & { shown: string[] }

const database = await startDatabase()
const db = connect(database.url)
try {
  const { VOYAGE_MIN_SIMILARITY } = readConfig({ DATABASE_URL: database.url, CODE_SECRET: 'x'.repeat(32) })
  const voyage = new SavedVoyage('none', MODEL, VOYAGE_MIN_SIMILARITY)
  const repository = new PrismaMemories(db, 'en', MODEL)
  const search = new Search(repository, voyage, { info() {}, error() {} })

  const accounts = new Map<string, { userId: string; names: Map<string, string> }>()
  for (const language of ['es', 'en'] as const) {
    const { id: userId } = await db.user.create({ data: { email: `${randomUUID()}@example.com` } })
    const names = new Map<string, string>()
    for (const [index, [name, text, details]] of notes[language].entries()) {
      const id = randomUUID()
      names.set(id, name)
      await repository.create(createMemory(id, { userId, spaceId: userId }, { text, ...details, language }, new Date(Date.now() - index * 1000)))
    }
    accounts.set(language, { userId, names })
  }
  /** Everyone asks the same, with the vectors that are there at that moment. */
  async function ask(wanted: Question['set']): Promise<Row[]> {
    const rows: Row[] = []
    for (const language of ['es', 'en'] as const) {
      const { userId, names } = accounts.get(language)!
      for (const question of questions[language].filter((each) => each.set === wanted)) {
        const { results } = await search.find({ userId, spaceId: userId }, question.text, LIMIT)
        rows.push({ ...question, shown: results.map(({ memory }) => names.get(memory.id)!) })
      }
    }
    return rows
  }

  const unindexed = await ask(set)
  const now = new Date(Date.now() + 1000)
  for (let jobs; (jobs = await repository.claim(MODEL, 100, now, new Date(now.getTime() + 60_000))).length > 0; ) {
    for (const job of jobs) await repository.complete(job, saved(documents, job.content), MODEL)
  }
  const indexed = await ask(set)
  voyage.down = true
  const down = await ask(set)

  console.log(`${MODEL}, ${set}, minimum similarity ${VOYAGE_MIN_SIMILARITY}`)
  console.table({ 'by meaning and words': summary(indexed), 'Voyage is down': summary(down), 'no note has a vector yet': summary(unindexed) })
  if (set === 'tuning') {
    for (const { text, right, shown } of indexed) {
      const extra = shown.filter((name) => !right.includes(name))
      const missing = right.filter((name) => !shown.includes(name))
      console.log(`${text} -> ${shown.slice(0, 5).join(', ') || '(nothing)'}${shown.length > 5 ? '…' : ''} | extra ${extra.length}${missing.length ? ` | MISSING ${missing.join(', ')}` : ''}`)
    }
  }
} finally {
  await db.$disconnect()
  await database.close()
}

function summary(rows: Row[]) {
  const count = (of: (row: Row) => number) => rows.reduce((total, row) => total + of(row), 0)
  const answered = rows.filter(({ right }) => right.length)
  const unanswered = rows.filter(({ right }) => !right.length)
  return {
    questions: rows.length,
    extra: count(({ right, shown }) => shown.filter((name) => !right.includes(name)).length),
    found: `${count(({ right, shown }) => right.filter((name) => shown.includes(name)).length)}/${count(({ right }) => right.length)}`,
    'right one first': `${answered.filter(({ right, shown }) => right.includes(shown[0] ?? '')).length}/${answered.length}`,
    'empty when there is no answer': `${unanswered.filter(({ shown }) => !shown.length).length}/${unanswered.length}`,
  }
}
