import type { IndexJob, IndexQueue, MemoryFilter, MemoryRepository, Page, Place } from '../../application/ports.ts'
import { AppError } from '../../domain/errors.ts'
import { FALLBACK_CONFIGURATION, type Language, textSearchConfigurations } from '../../domain/language.ts'
import { indexableContent, type Memory } from '../../domain/memory.ts'
import { Prisma } from '../../generated/prisma/client.ts'
import { photoOf } from './prisma-photos.ts'
import { isMember, memoriesOf } from './prisma-spaces.ts'
import type { PrismaClient } from './prisma.ts'

const whole = {
  photos: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  checklist: { orderBy: { position: 'asc' } },
} satisfies Prisma.MemoryInclude
type Row = Prisma.MemoryGetPayload<{ include: typeof whole }>

/** The text search configuration of the language of `memory`, a code that may be null. */
function configurationOf(memory: Prisma.Sql, defaultLanguage: Language): Prisma.Sql {
  const cases = textSearchConfigurations().map(([code, name]) => Prisma.sql`WHEN ${code} THEN ${name}`)
  return Prisma.sql`(CASE COALESCE(${memory}, ${defaultLanguage}) ${Prisma.join(cases, ' ')} ELSE ${FALLBACK_CONFIGURATION} END)::regconfig`
}

/*
 * There is no vector index on purpose: each search compares only the
 * memories of one space (hundreds or thousands), so it is exact. An HNSW index would search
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
    // One statement: the memory is never there without its list. If it was already there, nothing changes.
    const c = columns(m)
    const created = await this.db.$queryRaw<{ id: string }[]>`
      WITH saved AS (
        INSERT INTO memories (id, user_id, space_id, text, person, place, item, is_task, due_at, due_has_time, completed_at,
          mentioned_at, mentioned_has_time, language, created_at, updated_at, next_index_at)
        SELECT ${m.id}::uuid, ${m.userId}::uuid, ${m.spaceId}::uuid, ${c.text}, ${c.person}, ${c.place}, ${c.item}, ${c.isTask}::boolean,
          ${c.dueAt}::timestamptz, ${c.dueHasTime}::boolean, ${c.completedAt}::timestamptz,
          ${c.mentionedAt}::timestamptz, ${c.mentionedHasTime}::boolean, ${c.language},
          ${m.createdAt}::timestamptz, ${c.updatedAt}::timestamptz, ${m.createdAt}::timestamptz
        WHERE ${isMember(m.userId, Prisma.sql`${m.spaceId}::uuid`)}
        ON CONFLICT DO NOTHING
        RETURNING id
      ), items AS (${insertItems(m)})
      SELECT id FROM saved`
    return created.length === 1
  }

  async get(userId: string, id: string): Promise<Memory | null> {
    const row = await this.db.memory.findFirst({ where: { id, ...memoriesOf(userId) }, include: whole })
    return row && this.toDomain(row)
  }

  async list({ userId, spaceId }: Place, filter: MemoryFilter): Promise<Page<Memory>> {
    const pending = filter.status === 'pending'
    const dated = filter.dueFrom !== undefined || filter.dueTo !== undefined
    const byDue = pending || dated
    const same = (value: string) => ({ equals: value, mode: 'insensitive' as const })
    const base: Prisma.MemoryWhereInput = {
      ...memoriesOf(userId, spaceId),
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
    if (filter.dateFrom || filter.dateTo) return this.listByDate(userId, base, filter, cursor)
    const after = cursor && (byDue ? afterDue(cursor) : afterCreated(cursor))

    const [total, rows] = await Promise.all([
      this.db.memory.count({ where: base }),
      this.db.memory.findMany({
        include: whole,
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

  /** The date of a memory is in one of two columns, and Prisma can't sort by both: the dates of those days are sorted here. */
  private async listByDate(
    userId: string,
    base: Prisma.MemoryWhereInput,
    { dateFrom, dateTo, limit }: MemoryFilter,
    cursor: Cursor | undefined,
  ): Promise<Page<Memory>> {
    if (cursor && !cursor.date) throw invalidCursor()
    const during = { ...(dateFrom && { gte: dateFrom }), ...(dateTo && { lt: dateTo }) }
    const rows = await this.db.memory.findMany({
      select: { id: true, dueAt: true, mentionedAt: true },
      where: { AND: [base, { OR: [{ isTask: true, dueAt: during }, { dueAt: null, mentionedAt: during }] }] },
    })
    const dated = rows
      .map(({ id, dueAt, mentionedAt }) => ({ id, date: (dueAt ?? mentionedAt)! }))
      .sort((a, b) => a.date.getTime() - b.date.getTime() || (a.id < b.id ? -1 : 1))
    const after = ({ id, date }: { id: string; date: Date }) =>
      !cursor?.date || date > cursor.date || (date.getTime() === cursor.date.getTime() && id > cursor.id)
    const rest = dated.filter(after)
    const page = rest.slice(0, limit)
    const last = page.at(-1)
    return {
      items: await this.load(userId, page),
      next: rest.length > limit && last ? formatCursor(last.date, last.id) : null,
      total: dated.length,
    }
  }

  async save(userId: string, m: Memory, readAt: Date, changed: { content: boolean; checklist: boolean }): Promise<boolean> {
    if (!changed.checklist) {
      const { count } = await this.db.memory.updateMany({
        where: { id: m.id, ...memoriesOf(userId), updatedAt: readAt },
        data: {
          ...columns(m),
          ...(changed.content && {
            embeddingModel: null,
            revision: { increment: 1 },
            indexAttempts: 0,
            nextIndexAt: m.updatedAt,
          }),
        },
      })
      return count === 1
    }
    // One statement, for the memory and its list. The items are replaced only if the memory was saved.
    const c = columns(m)
    const reindex = changed.content
      ? Prisma.sql`, embedding_model = NULL, revision = revision + 1, index_attempts = 0, next_index_at = ${m.updatedAt}::timestamptz`
      : Prisma.empty
    const saved = await this.db.$queryRaw<{ id: string }[]>`
      WITH saved AS (
        UPDATE memories
        SET text = ${c.text}, person = ${c.person}, place = ${c.place}, item = ${c.item}, is_task = ${c.isTask}::boolean,
          due_at = ${c.dueAt}::timestamptz, due_has_time = ${c.dueHasTime}::boolean,
          completed_at = ${c.completedAt}::timestamptz, mentioned_at = ${c.mentionedAt}::timestamptz,
          mentioned_has_time = ${c.mentionedHasTime}::boolean, language = ${c.language},
          updated_at = ${c.updatedAt}::timestamptz${reindex}
        WHERE id = ${m.id}::uuid AND ${isMember(userId, Prisma.sql`memories.space_id`)} AND updated_at = ${readAt}::timestamptz
        RETURNING id
      ), removed AS (
        DELETE FROM checklist_items i USING saved
        WHERE i.memory_id = saved.id AND i.id <> ALL (${m.checklist.map(({ id }) => id)}::uuid[])
      ), items AS (
        ${insertItems(m)}
        ON CONFLICT (memory_id, id) DO UPDATE
        SET text = excluded.text, position = excluded.position, completed_at = excluded.completed_at
      )
      SELECT id FROM saved`
    return saved.length === 1
  }

  async setItemCompleted(userId: string, id: string, itemId: string, completed: boolean, now: Date): Promise<void> {
    // The memory is locked before its item, as when saving. `updated_at` always
    // goes forward, so that an edit of what was there before is refused.
    await this.db.$executeRaw`
      WITH mine AS (
        SELECT id FROM memories WHERE id = ${id}::uuid AND ${isMember(userId, Prisma.sql`memories.space_id`)} FOR UPDATE
      ), changed AS (
        UPDATE checklist_items i
        SET completed_at = CASE WHEN ${completed}::boolean THEN ${now}::timestamptz END
        FROM mine
        WHERE i.memory_id = mine.id AND i.id = ${itemId}::uuid
          AND (i.completed_at IS NOT NULL) <> ${completed}::boolean
        RETURNING i.memory_id
      )
      UPDATE memories SET updated_at = GREATEST(${now}::timestamptz, updated_at + interval '1 millisecond')
      WHERE id IN (SELECT memory_id FROM changed)`
  }

  async delete(userId: string, id: string): Promise<boolean> {
    const { count } = await this.db.memory.deleteMany({ where: { id, ...memoriesOf(userId) } })
    return count === 1
  }

  async searchByMeaning(
    { userId, spaceId }: Place,
    { vector, model, minSimilarity, minShareOfBest, limit }: Parameters<MemoryRepository['searchByMeaning']>[1],
  ): Promise<Memory[]> {
    const v = JSON.stringify(vector)
    const ranked = await this.db.$queryRaw<{ id: string }[]>`
      WITH compared AS (
        SELECT id, created_at, 1 - (embedding <=> ${v}::vector) AS similarity
        FROM memories
        WHERE space_id = ${spaceId}::uuid AND ${isMember(userId, Prisma.sql`${spaceId}::uuid`)} AND embedding_model = ${model}
      )
      SELECT id FROM compared
      WHERE similarity >= ${minSimilarity}::float8
        AND similarity >= ${minShareOfBest}::float8 * (SELECT max(similarity) FROM compared)
      ORDER BY similarity DESC, created_at DESC
      LIMIT ${limit}::int`
    return this.load(userId, ranked)
  }

  async searchByKeywords(
    { userId, spaceId }: Place,
    query: string,
    { also, limit }: Parameters<MemoryRepository['searchByKeywords']>[2],
  ): Promise<Memory[]> {
    // Each memory, and the question, are read in the language of that memory, so
    // that both have the same stems and neither counts the common words.
    const configuration = configurationOf(Prisma.sql`m.language`, this.defaultLanguage)
    const accepted =
      also === 'closest' ? Prisma.sql`matched = max(matched) OVER ()` : Prisma.sql`matched = asked OR NOT indexed`
    const ranked = await this.db.$queryRaw<{ id: string }[]>`
      WITH mine AS (
        SELECT m.id, m.created_at, m.embedding_model IS NOT DISTINCT FROM ${this.model} AS indexed,
          ${configuration} AS configuration, concat_ws(' ', m.text, m.person, m.place, m.item) AS content
        FROM memories m
        WHERE m.space_id = ${spaceId}::uuid AND ${isMember(userId, Prisma.sql`${spaceId}::uuid`)}
      ), matches AS (
        SELECT mine.id, mine.created_at, mine.indexed, cardinality(d.words) AS asked,
          (SELECT count(*) FROM unnest(d.words) AS word WHERE word = ANY (tsvector_to_array(d.doc))) AS matched,
          ts_rank(d.doc, d.any_word) AS rank
        FROM mine
        CROSS JOIN LATERAL (
          SELECT
            to_tsvector(mine.configuration, mine.content) AS doc,
            tsvector_to_array(to_tsvector(mine.configuration, ${query})) AS words,
            replace(plainto_tsquery(mine.configuration, ${query})::text, '&', '|')::tsquery AS any_word
        ) d
      ), chosen AS (
        SELECT id, created_at, matched, rank, ${accepted} AS accepted FROM matches WHERE matched > 0
      )
      SELECT id FROM chosen
      WHERE accepted
      ORDER BY matched DESC, rank DESC, created_at DESC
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
      where: { ...memoriesOf(userId), id: { in: ranked.map((r) => r.id) } },
      include: whole,
    })
    const byId = new Map(rows.map((r) => [r.id, this.toDomain(r)]))
    return ranked.flatMap(({ id }) => byId.get(id) ?? [])
  }

  private toDomain(r: Row): Memory {
    return {
      id: r.id,
      userId: r.userId,
      spaceId: r.spaceId,
      text: r.text,
      person: r.person,
      place: r.place,
      item: r.item,
      task: r.isTask ? { dueAt: r.dueAt, hasTime: r.dueAt !== null && r.dueHasTime, completedAt: r.completedAt } : null,
      mentionedDate: r.mentionedAt && { at: r.mentionedAt, hasTime: r.mentionedHasTime },
      language: r.language,
      photos: r.photos.map(photoOf),
      checklist: r.checklist.map(({ id, text, completedAt }) => ({ id, text, completedAt })),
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
    // As the default of the column when there is no date.
    dueHasTime: m.task?.dueAt ? m.task.hasTime : true,
    completedAt: m.task?.completedAt ?? null,
    mentionedAt: m.mentionedDate?.at ?? null,
    mentionedHasTime: m.mentionedDate?.hasTime ?? true,
    language: m.language,
    updatedAt: m.updatedAt,
  }
}

/** The items of a memory that was written in the same statement, as `saved`. */
function insertItems({ checklist }: Memory): Prisma.Sql {
  const rows = checklist.map(({ id, text, completedAt }, position) => ({ id, text, position, completed_at: completedAt }))
  return Prisma.sql`
    INSERT INTO checklist_items (memory_id, id, text, position, completed_at)
    SELECT saved.id, i.id, i.text, i.position, i.completed_at
    FROM saved, jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
      AS i(id uuid, text text, position int, completed_at timestamptz)`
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
