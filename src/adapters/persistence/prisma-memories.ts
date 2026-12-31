import type { Changed, Clock, IndexJob, IndexQueue, MemoryFilter, MemoryRepository, NewJob, Page, Place, SearchFilter } from '../../application/ports.ts'
import { AppError } from '../../domain/errors.ts'
import { FALLBACK_CONFIGURATION, type Language, textSearchConfigurations } from '../../domain/language.ts'
import { indexableContent, type Memory, type MemorySource } from '../../domain/memory.ts'
import type { Visibility } from '../../domain/permissions.ts'
import { occurrences, type Repeat } from '../../domain/repeat.ts'
import { Prisma } from '../../generated/prisma/client.ts'
import { allows, canSaveIn, isVisible, visibleTo } from './access.ts'
import { documentOf, readingOf } from './prisma-documents.ts'
import { factOf } from './prisma-facts.ts'
import { insertJobs } from './prisma-jobs.ts'
import { photoOf } from './prisma-photos.ts'
import type { PrismaClient } from './prisma.ts'

const whole = {
  photos: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  documents: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  readings: { select: { fileId: true, status: true, reason: true }, orderBy: { fileId: 'asc' } },
  checklist: { orderBy: { position: 'asc' } },
  shares: { select: { userId: true }, orderBy: { userId: 'asc' } },
  facts: { orderBy: [{ kind: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] },
} satisfies Prisma.MemoryInclude
/** More than a house has. */
const MOST_THINGS = 1_000
type Row = Prisma.MemoryGetPayload<{ include: typeof whole }>

/** The text search configuration of the language of `memory`, a code that may be null. */
export function configurationOf(memory: Prisma.Sql, defaultLanguage: Language): Prisma.Sql {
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
    private readonly clock: Clock = () => new Date(),
  ) {}

  async create(m: Memory, jobs: NewJob[] = []): Promise<boolean> {
    // One statement: the memory is never there without its list. If it was already there, nothing changes.
    const c = columns(m)
    const created = await this.db.$queryRaw<{ id: string }[]>`
      WITH saved AS (
        INSERT INTO memories (id, user_id, space_id, text, person, place, item, is_task, due_at, due_has_time, due_repeat, completed_at,
          mentioned_at, mentioned_has_time, language, visibility, shared_until, customer_id, source, source_id, created_at, updated_at, next_index_at)
        SELECT ${m.id}::uuid, ${m.userId}::uuid, ${m.spaceId}::uuid, ${c.text}, ${c.person}, ${c.place}, ${c.item}, ${c.isTask}::boolean,
          ${c.dueAt}::timestamptz, ${c.dueHasTime}::boolean, ${c.dueRepeat}::jsonb, ${c.completedAt}::timestamptz,
          ${c.mentionedAt}::timestamptz, ${c.mentionedHasTime}::boolean, ${c.language},
          ${c.visibility}, ${c.sharedUntil}::timestamptz, ${m.customerId}::uuid, ${m.source.type}, ${m.source.id}, ${m.createdAt}::timestamptz, ${c.updatedAt}::timestamptz, ${m.createdAt}::timestamptz
        WHERE ${canSaveIn(m.spaceId, m.userId)}
        ON CONFLICT DO NOTHING
        RETURNING id
      ), items AS (${insertItems(m)}), shares AS (${insertShares(m)})${withJobs(jobs)}
      SELECT id FROM saved`
    return created.length === 1
  }

  async get(userId: string, id: string): Promise<Memory | null> {
    const row = await this.db.memory.findFirst({ where: { id, ...visibleTo(userId, this.clock()) }, include: whole })
    return row && this.toDomain(row)
  }

  async aboutThings({ userId, spaceId }: Place): Promise<Memory[]> {
    const rows = await this.db.memory.findMany({
      where: {
        ...visibleTo(userId, this.clock(), spaceId),
        OR: [{ item: { not: null } }, { documents: { some: {} } }, { facts: { some: { kind: { not: 'loan' }, status: { not: 'rejected' } } } }],
      },
      include: whole,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: MOST_THINGS,
    })
    return rows.map((row) => this.toDomain(row))
  }

  async move(...[userId, id, { spaceId, audience }, readAt, now]: Parameters<MemoryRepository['move']>): Promise<boolean> {
    return this.db.$transaction(async (tx) => {
      const moved = await tx.$executeRaw`
        UPDATE memories m SET space_id = ${spaceId}::uuid, visibility = ${audience.visibility}, shared_until = ${audience.until}::timestamptz,
          updated_at = GREATEST(${now}::timestamptz, m.updated_at + interval '1 millisecond')
        WHERE m.id = ${id}::uuid AND m.user_id = ${userId}::uuid AND m.updated_at = ${readAt}::timestamptz
          AND ${allows('edit', userId, now)} AND ${canSaveIn(spaceId, userId)}`
      if (moved === 0) return false
      await tx.memoryShare.deleteMany({ where: { memoryId: id } })
      await tx.$executeRaw`
        INSERT INTO memory_shares (memory_id, space_id, user_id)
        SELECT ${id}::uuid, ms.space_id, ms.user_id FROM memberships ms
        WHERE ms.space_id = ${spaceId}::uuid AND ms.user_id = ANY (${audience.with}::uuid[])`
      return true
    })
  }

  async findBySource(userId: string, { type, id }: MemorySource): Promise<Memory | null> {
    const row = await this.db.memory.findFirst({
      where: { userId, source: type, sourceId: id, ...visibleTo(userId, this.clock()) },
      include: whole,
    })
    return row && this.toDomain(row)
  }

  async list({ userId, spaceId }: Place, filter: MemoryFilter): Promise<Page<Memory>> {
    const pending = filter.status === 'pending'
    const same = (value: string) => ({ equals: value, mode: 'insensitive' as const })
    const base: Prisma.MemoryWhereInput = {
      ...visibleTo(userId, this.clock(), spaceId),
      ...(pending && { isTask: true, completedAt: null }),
      ...(filter.person && { person: same(filter.person) }),
      ...(filter.place && { place: same(filter.place) }),
      ...(filter.item && { item: same(filter.item) }),
      ...(filter.customerId && { customerId: filter.customerId }),
    }
    const cursor = filter.cursor === undefined ? undefined : parseCursor(filter.cursor)
    if (filter.dueFrom || filter.dueTo) base.isTask = true
    if (filter.dateFrom || filter.dateTo || filter.dueFrom || filter.dueTo) return this.listByDate(userId, base, filter, cursor)
    const after = cursor && (pending ? afterDue(cursor) : afterCreated(cursor))

    const [total, rows] = await Promise.all([
      this.db.memory.count({ where: base }),
      this.db.memory.findMany({
        include: whole,
        where: after ? { AND: [base, after] } : base,
        orderBy: pending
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
      next: hasMore ? formatCursor(pending ? last.dueAt : last.createdAt, last.id) : null,
      total,
    }
  }

  /**
   * The date of a memory is in one of two columns, and Prisma can't sort by both: the dates of those days are sorted here.
   * A series is there once, by the first of them that it has, although its next one is before.
   */
  private async listByDate(
    userId: string,
    base: Prisma.MemoryWhereInput,
    { dateFrom, dateTo, dueFrom, dueTo, limit }: MemoryFilter,
    cursor: Cursor | undefined,
  ): Promise<Page<Memory>> {
    if (cursor && !cursor.date) throw invalidCursor()
    const between = (from?: Date, to?: Date) => ({ ...(from && { gte: from }), ...(to && { lt: to }) })
    const mentioned: Prisma.MemoryWhereInput[] = dateFrom || dateTo ? [{ dueAt: null, mentionedAt: between(dateFrom, dateTo) }] : []
    // Both at once are only asked for by hand.
    const from = dateFrom && dueFrom ? (dateFrom > dueFrom ? dateFrom : dueFrom) : (dateFrom ?? dueFrom)
    const to = dateTo && dueTo ? (dateTo < dueTo ? dateTo : dueTo) : (dateTo ?? dueTo)
    const series: Prisma.MemoryWhereInput[] = from ? [{ dueRepeat: { not: Prisma.DbNull }, completedAt: null, dueAt: { lt: from } }] : []
    const rows = await this.db.memory.findMany({
      select: { id: true, dueAt: true, dueHasTime: true, dueRepeat: true, mentionedAt: true },
      where: { AND: [base, { OR: [{ isTask: true, dueAt: between(from, to) }, ...mentioned, ...series] }] },
    })
    const dated = rows
      .flatMap(({ id, dueAt, dueHasTime, dueRepeat, mentionedAt }) => {
        const repeat = repeatOf(dueRepeat)
        if (!dueAt || !from || dueAt >= from || !repeat) return [{ id, date: (dueAt ?? mentionedAt)! }]
        const [date] = occurrences({ dueAt, hasTime: dueHasTime }, repeat, new Date(from.getTime() - 1), 1)
        return date && (!to || date < to) ? [{ id, date }] : []
      })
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

  async save(userId: string, m: Memory, readAt: Date, changed: Changed, jobs: NewJob[] = []): Promise<boolean> {
    // One statement, for the memory with its list and its people. They are replaced only if the memory was saved.
    const c = columns(m)
    const reindex = changed.content
      ? Prisma.sql`, embedding_model = NULL, revision = revision + 1, index_attempts = 0, next_index_at = ${m.updatedAt}::timestamptz`
      : Prisma.empty
    const checklist = changed.checklist
      ? Prisma.sql`, removed AS (
        DELETE FROM checklist_items i USING saved
        WHERE i.memory_id = saved.id AND i.id <> ALL (${m.checklist.map(({ id }) => id)}::uuid[])
      ), items AS (
        ${insertItems(m)}
        ON CONFLICT (memory_id, id) DO UPDATE
        SET text = excluded.text, position = excluded.position, completed_at = excluded.completed_at
      )`
      : Prisma.empty
    // What was read in the old words no longer counts, unless someone confirmed it.
    const facts = changed.content
      ? Prisma.sql`, forgotten AS (
          DELETE FROM memory_facts WHERE memory_id IN (SELECT id FROM saved) AND source = 'text' AND status IN ('extracted', 'inferred')
        )`
      : Prisma.empty
    const audience = changed.audience
      ? Prisma.sql`, unshared AS (
        DELETE FROM memory_shares sh USING saved
        WHERE sh.memory_id = saved.id AND sh.user_id <> ALL (${m.audience.with}::uuid[])
      ), shares AS (${insertShares(m)} ON CONFLICT DO NOTHING)`
      : Prisma.empty
    const saved = await this.db.$queryRaw<{ id: string }[]>`
      WITH saved AS (
        UPDATE memories m
        SET text = ${c.text}, person = ${c.person}, place = ${c.place}, item = ${c.item}, is_task = ${c.isTask}::boolean,
          due_at = ${c.dueAt}::timestamptz, due_has_time = ${c.dueHasTime}::boolean, due_repeat = ${c.dueRepeat}::jsonb,
          completed_at = ${c.completedAt}::timestamptz, mentioned_at = ${c.mentionedAt}::timestamptz,
          mentioned_has_time = ${c.mentionedHasTime}::boolean, language = ${c.language},
          visibility = ${c.visibility}, shared_until = ${c.sharedUntil}::timestamptz,
          customer_id = ${m.customerId}::uuid, updated_at = ${c.updatedAt}::timestamptz${reindex}
        WHERE m.id = ${m.id}::uuid AND m.updated_at = ${readAt}::timestamptz AND ${allows(changed.action, userId, this.clock())}
        RETURNING id
      )${checklist}${audience}${facts}${withJobs(jobs)}
      SELECT id FROM saved`
    return saved.length === 1
  }

  async setItemCompleted(userId: string, id: string, itemId: string, completed: boolean, now: Date): Promise<void> {
    // The memory is locked before its item, as when saving. `updated_at` always
    // goes forward, so that an edit of what was there before is refused.
    await this.db.$executeRaw`
      WITH mine AS (
        SELECT m.id FROM memories m WHERE m.id = ${id}::uuid AND ${allows('complete', userId, this.clock())} FOR UPDATE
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
    const count = await this.db.$executeRaw`
      DELETE FROM memories m WHERE m.id = ${id}::uuid AND ${allows('delete', userId, this.clock())}`
    return count === 1
  }

  async searchByMeaning(
    { userId, spaceId }: Place,
    { vector, model, minSimilarity, minShareOfBest, limit, filter }: Parameters<MemoryRepository['searchByMeaning']>[1],
  ): Promise<Memory[]> {
    const v = JSON.stringify(vector)
    const ranked = await this.db.$queryRaw<{ id: string }[]>`
      WITH compared AS (
        SELECT m.id, m.created_at, 1 - (m.embedding <=> ${v}::vector) AS similarity
        FROM memories m
        WHERE m.space_id = ${spaceId}::uuid AND ${isVisible(userId, this.clock())} AND m.embedding_model = ${model}${matching(filter)}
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
    { also, limit, filter }: Parameters<MemoryRepository['searchByKeywords']>[2],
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
        WHERE m.space_id = ${spaceId}::uuid AND ${isVisible(userId, this.clock())}${matching(filter)}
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
      where: { ...visibleTo(userId, this.clock()), id: { in: ranked.map((r) => r.id) } },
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
      customerId: r.customerId,
      audience: { visibility: r.visibility as Visibility, with: r.shares.map(({ userId }) => userId), until: r.sharedUntil },
      text: r.text,
      person: r.person,
      place: r.place,
      item: r.item,
      task: r.isTask ? { dueAt: r.dueAt, hasTime: r.dueAt !== null && r.dueHasTime, completedAt: r.completedAt, repeat: repeatOf(r.dueRepeat) } : null,
      mentionedDate: r.mentionedAt && { at: r.mentionedAt, hasTime: r.mentionedHasTime },
      language: r.language,
      photos: r.photos.map(photoOf),
      documents: r.documents.map(documentOf),
      readings: r.readings.map(readingOf),
      checklist: r.checklist.map(({ id, text, completedAt }) => ({ id, text, completedAt })),
      facts: r.facts.map(factOf),
      source: { type: r.source, id: r.sourceId },
      revision: r.revision,
      indexed: r.embeddingModel === this.model,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }
  }
}

/** As `columns` wrote it. */
export function repeatOf(value: unknown): Repeat | null {
  const kept = value as (Omit<Repeat, 'last'> & { last: string | null }) | null
  return kept && { ...kept, last: kept.last === null ? null : new Date(kept.last) }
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
    dueRepeat: m.task?.repeat ? JSON.stringify(m.task.repeat) : null,
    completedAt: m.task?.completedAt ?? null,
    mentionedAt: m.mentionedDate?.at ?? null,
    mentionedHasTime: m.mentionedDate?.hasTime ?? true,
    language: m.language,
    visibility: m.audience.visibility,
    sharedUntil: m.audience.until,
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

/** The same as in `list`, over `m`. */
function matching({ status, dateFrom, dateTo, person, place, item }: SearchFilter = {}): Prisma.Sql {
  const conditions: Prisma.Sql[] = []
  if (status === 'pending') conditions.push(Prisma.sql`m.is_task AND m.completed_at IS NULL`)
  const date = Prisma.sql`coalesce(CASE WHEN m.is_task THEN m.due_at END, CASE WHEN m.due_at IS NULL THEN m.mentioned_at END)`
  // A series goes on after its next one. Which days it has is not looked at: the words say what is asked for.
  if (dateFrom) conditions.push(Prisma.sql`(${date} >= ${dateFrom}::timestamptz OR
    (m.due_repeat IS NOT NULL AND m.completed_at IS NULL AND (m.due_repeat->>'until')::date >= ${dateFrom}::timestamptz::date))`)
  if (dateTo) conditions.push(Prisma.sql`${date} < ${dateTo}::timestamptz`)
  if (person) conditions.push(Prisma.sql`lower(m.person) = lower(${person})`)
  if (place) conditions.push(Prisma.sql`lower(m.place) = lower(${place})`)
  if (item) conditions.push(Prisma.sql`lower(m.item) = lower(${item})`)
  return conditions.length ? Prisma.sql` AND ${Prisma.join(conditions, ' AND ')}` : Prisma.empty
}

/** Nothing is asked for later if the memory was not saved. */
const withJobs = (jobs: NewJob[]): Prisma.Sql =>
  jobs.length ? Prisma.sql`, asked AS (${insertJobs(jobs, Prisma.sql`WHERE EXISTS (SELECT 1 FROM saved)`)})` : Prisma.empty

/** The people a memory is shared with, written in the same statement, as `saved`. */
function insertShares({ spaceId, audience }: Memory): Prisma.Sql {
  return Prisma.sql`
    INSERT INTO memory_shares (memory_id, space_id, user_id)
    SELECT saved.id, ms.space_id, ms.user_id
    FROM saved, memberships ms
    WHERE ms.space_id = ${spaceId}::uuid AND ms.user_id = ANY (${audience.with}::uuid[])`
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
