import type { IndexJob, IndexQueue, MemoryFilter, MemoryRepository, Page } from '../../application/ports.ts'
import { AppError } from '../../domain/errors.ts'
import { FALLBACK_CONFIGURATION, type Language, textSearchConfigurations } from '../../domain/language.ts'
import { indexableContent, type Memory } from '../../domain/memory.ts'
import { Prisma } from '../../generated/prisma/client.ts'
import { photoOf } from './prisma-photos.ts'
import type { PrismaClient } from './prisma.ts'

const withPhotos = { photos: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } } satisfies Prisma.MemoryInclude
type Row = Prisma.MemoryGetPayload<{ include: typeof withPhotos }>

/** The text search configuration of the language of `memory`, a code that may be null. */
function configurationOf(memory: Prisma.Sql, defaultLanguage: Language): Prisma.Sql {
  const cases = textSearchConfigurations().map(([code, name]) => Prisma.sql`WHEN ${code} THEN ${name}`)
  return Prisma.sql`(CASE COALESCE(${memory}, ${defaultLanguage}) ${Prisma.join(cases, ' ')} ELSE ${FALLBACK_CONFIGURATION} END)::regconfig`
}

/*
 * There is no vector index on purpose: each search compares only one person's
 * memories (hundreds or thousands), so it is exact. An HNSW index would search
 * everyone's and filter afterwards, losing results.
 */
export class PrismaMemories implements MemoryRepository, IndexQueue {
  constructor(
    private readonly db: PrismaClient,
    /** For memories saved without a language. */
    private readonly defaultLanguage: Language,
    /** Model in use: memories indexed with another one can't be found by meaning. */
    private readonly model: string,
  ) {}

  async create(m: Memory): Promise<boolean> {
    const { count } = await this.db.memory.createMany({
      data: [{ id: m.id, userId: m.userId, createdAt: m.createdAt, nextIndexAt: m.createdAt, ...columns(m) }],
      skipDuplicates: true,
    })
    return count === 1
  }

  async get(userId: string, id: string): Promise<Memory | null> {
    const row = await this.db.memory.findFirst({ where: { id, userId }, include: withPhotos })
    return row && this.toDomain(row)
  }

  async list(userId: string, filter: MemoryFilter): Promise<Page<Memory>> {
    const pending = filter.status === 'pending'
    const dated = filter.dueFrom !== undefined || filter.dueTo !== undefined
    const byDue = pending || dated
    const same = (value: string) => ({ equals: value, mode: 'insensitive' as const })
    const base: Prisma.MemoryWhereInput = {
      userId,
      ...(pending && { isTask: true, completedAt: null }),
      ...(dated && {
        isTask: true,
        dueAt: { ...(filter.dueFrom && { gte: filter.dueFrom }), ...(filter.dueTo && { lt: filter.dueTo }) },
      }),
      ...(filter.person && { person: same(filter.person) }),
      ...(filter.place && { place: same(filter.place) }),
      ...(filter.item && { item: same(filter.item) }),
    }
    const cursor = filter.cursor === undefined ? undefined : parseCursor(filter.cursor)
    const after = cursor && (byDue ? afterDue(cursor) : afterCreated(cursor))

    const [total, rows] = await Promise.all([
      this.db.memory.count({ where: base }),
      this.db.memory.findMany({
        include: withPhotos,
        where: after ? { AND: [base, after] } : base,
        orderBy: byDue
          ? [{ dueAt: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }]
          : [{ createdAt: 'desc' }, { id: 'desc' }],
        take: filter.limit + 1,
      }),
    ])
    const page = rows.slice(0, filter.limit)
    const last = page.at(-1)
    const hasMore = rows.length > filter.limit && last
    return {
      items: page.map((r) => this.toDomain(r)),
      next: hasMore ? formatCursor(byDue ? last.dueAt : last.createdAt, last.id) : null,
      total,
    }
  }

  async save(m: Memory, readAt: Date, reindex: boolean): Promise<boolean> {
    const { count } = await this.db.memory.updateMany({
      where: { id: m.id, userId: m.userId, updatedAt: readAt },
      data: {
        ...columns(m),
        ...(reindex && {
          embeddingModel: null,
          revision: { increment: 1 },
          indexAttempts: 0,
          nextIndexAt: m.updatedAt,
        }),
      },
    })
    return count === 1
  }

  async delete(userId: string, id: string): Promise<boolean> {
    const { count } = await this.db.memory.deleteMany({ where: { id, userId } })
    return count === 1
  }

  async searchByMeaning(
    userId: string,
    { vector, model, minSimilarity, limit }: { vector: number[]; model: string; minSimilarity: number; limit: number },
  ): Promise<Memory[]> {
    const v = JSON.stringify(vector)
    const ranked = await this.db.$queryRaw<{ id: string }[]>`
      SELECT id FROM memories
      WHERE user_id = ${userId}::uuid
        AND embedding_model = ${model}
        AND 1 - (embedding <=> ${v}::vector) >= ${minSimilarity}::float8
      ORDER BY embedding <=> ${v}::vector, created_at DESC
      LIMIT ${limit}::int`
    return this.load(userId, ranked)
  }

  async searchByKeywords(userId: string, query: string, limit: number): Promise<Memory[]> {
    // Each memory, and the question, are read in the language of that memory, so
    // that both have the same stems. One matching word is enough; memories that
    // match more words come first.
    const configuration = configurationOf(Prisma.sql`m.language`, this.defaultLanguage)
    const ranked = await this.db.$queryRaw<{ id: string }[]>`
      WITH mine AS (
        SELECT m.id, m.created_at, ${configuration} AS configuration,
          concat_ws(' ', m.text, m.person, m.place, m.item) AS content
        FROM memories m
        WHERE m.user_id = ${userId}::uuid
      )
      SELECT mine.id
      FROM mine
      CROSS JOIN LATERAL (
        SELECT
          to_tsvector(mine.configuration, mine.content) AS doc,
          replace(plainto_tsquery(mine.configuration, ${query})::text, '&', '|')::tsquery AS q
      ) d
      WHERE d.doc @@ d.q
      ORDER BY ts_rank(d.doc, d.q) DESC, mine.created_at DESC
      LIMIT ${limit}::int`
    return this.load(userId, ranked)
  }

  async claim(model: string, limit: number, now: Date, claimedUntil: Date): Promise<IndexJob[]> {
    const rows = await this.db.$queryRaw<
      (Pick<Memory, 'id' | 'text' | 'person' | 'place' | 'item'> & { revision: number; attempts: number })[]
    >`
      UPDATE memories SET next_index_at = ${claimedUntil}::timestamptz
      WHERE id IN (
        SELECT id FROM memories
        WHERE next_index_at <= ${now}::timestamptz
          -- Same as IS DISTINCT FROM, but able to use the index.
          AND (embedding_model IS NULL OR embedding_model < ${model} OR embedding_model > ${model})
        ORDER BY next_index_at
        LIMIT ${limit}::int
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, text, person, place, item, revision, index_attempts AS attempts`
    return rows.map((r) => ({
      id: r.id,
      revision: r.revision,
      attempts: r.attempts,
      content: indexableContent(r),
    }))
  }

  async complete(job: IndexJob, vector: number[], model: string): Promise<void> {
    await this.db.$executeRaw`
      UPDATE memories
      SET embedding = ${JSON.stringify(vector)}::vector, embedding_model = ${model}, index_attempts = 0
      WHERE id = ${job.id}::uuid AND revision = ${job.revision}::int`
  }

  async retryLater(job: IndexJob, nextAttempt: Date): Promise<void> {
    await this.db.memory.updateMany({
      where: { id: job.id, revision: job.revision },
      data: { indexAttempts: { increment: 1 }, nextIndexAt: nextAttempt },
    })
  }

  /** Loads the memories and keeps the order of `ranked`. */
  private async load(userId: string, ranked: { id: string }[]): Promise<Memory[]> {
    if (ranked.length === 0) return []
    const rows = await this.db.memory.findMany({
      where: { userId, id: { in: ranked.map((r) => r.id) } },
      include: withPhotos,
    })
    const byId = new Map(rows.map((r) => [r.id, this.toDomain(r)]))
    return ranked.flatMap(({ id }) => byId.get(id) ?? [])
  }

  private toDomain(r: Row): Memory {
    return {
      id: r.id,
      userId: r.userId,
      text: r.text,
      person: r.person,
      place: r.place,
      item: r.item,
      task: r.isTask ? { dueAt: r.dueAt, completedAt: r.completedAt } : null,
      language: r.language,
      photos: r.photos.map(photoOf),
      indexed: r.embeddingModel === this.model,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }
  }
}

function columns(m: Memory) {
  return {
    text: m.text,
    person: m.person,
    place: m.place,
    item: m.item,
    isTask: m.task !== null,
    dueAt: m.task?.dueAt ?? null,
    completedAt: m.task?.completedAt ?? null,
    language: m.language,
    updatedAt: m.updatedAt,
  }
}

interface Cursor {
  date: Date | null
  id: string
}

function afterCreated({ date, id }: Cursor): Prisma.MemoryWhereInput {
  if (!date) throw invalidCursor()
  return { OR: [{ createdAt: { lt: date } }, { createdAt: date, id: { lt: id } }] }
}

function afterDue({ date, id }: Cursor): Prisma.MemoryWhereInput {
  const sameDate = { dueAt: date, id: { gt: id } }
  if (!date) return sameDate
  return { OR: [{ dueAt: { gt: date } }, sameDate, { dueAt: null }] }
}

function formatCursor(date: Date | null, id: string): string {
  return Buffer.from(`${date?.toISOString() ?? ''}|${id}`).toString('base64url')
}

function parseCursor(cursor: string): Cursor {
  const [rawDate = '', id = ''] = Buffer.from(cursor, 'base64url').toString().split('|')
  const date = rawDate === '' ? null : new Date(rawDate)
  const validDate = date === null || (date.getUTCFullYear() > 0 && date.getUTCFullYear() < 3000)
  const validId = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)
  if (!validId || !validDate) throw invalidCursor()
  return { date, id }
}

function invalidCursor(): AppError {
  return new AppError('invalid_input', "The cursor isn't valid.")
}
