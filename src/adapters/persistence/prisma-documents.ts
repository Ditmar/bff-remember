import type { Clock, DocumentRepository, FileMatch, NewJob, Place, ReadingRepository } from '../../application/ports.ts'
import type { Document, DocumentType, Page, Reading, ReadingProblem } from '../../domain/document.ts'
import { Prisma } from '../../generated/prisma/client.ts'
import type { Language } from '../../domain/language.ts'
import { allows, isVisible, visibleTo } from './access.ts'
import { configurationOf } from './prisma-memories.ts'
import { insertJobs } from './prisma-jobs.ts'
import type { PrismaClient } from './prisma.ts'

export class PrismaDocuments implements DocumentRepository, ReadingRepository {
  constructor(
    private readonly db: PrismaClient,
    private readonly clock: Clock = () => new Date(),
    /** For memories saved without a language. */
    private readonly defaultLanguage: Language = 'es',
  ) {}

  async find(userId: string, id: string): Promise<{ document: Document; isVisible: boolean } | null> {
    const row = await this.db.document.findUnique({ where: { id } })
    return row && { document: documentOf(row), isVisible: (await this.count(userId, row.memoryId)) !== null }
  }

  async search({ userId, spaceId }: Place, query: string, limit: number): Promise<FileMatch[]> {
    // Each page and the question are read in the language of the memory, as in `searchByKeywords`.
    return this.db.$queryRaw<FileMatch[]>`
      WITH pages AS (
        SELECT m.id AS memory_id, r.file_id, m.created_at, d.name, d.content_type, (p.value ->> 'page')::int AS page, p.value ->> 'text' AS text,
          ${configurationOf(Prisma.sql`m.language`, this.defaultLanguage)} AS configuration
        FROM memories m
        JOIN file_readings r ON r.memory_id = m.id AND r.text IS NOT NULL
        LEFT JOIN documents d ON d.id = r.file_id
        CROSS JOIN LATERAL jsonb_array_elements(r.text) AS p
        WHERE m.space_id = ${spaceId}::uuid AND ${isVisible(userId, this.clock())}
      ), matches AS (
        SELECT pages.*, q.any_word, cardinality(q.words) AS asked, ts_rank(q.doc, q.any_word) AS rank,
          (SELECT count(*) FROM unnest(q.words) AS word WHERE word = ANY (tsvector_to_array(q.doc))) AS matched
        FROM pages
        CROSS JOIN LATERAL (
          SELECT to_tsvector(pages.configuration, pages.text) AS doc,
            tsvector_to_array(to_tsvector(pages.configuration, ${query})) AS words,
            replace(plainto_tsquery(pages.configuration, ${query})::text, '&', '|')::tsquery AS any_word
        ) q
      ), chosen AS (
        SELECT * FROM matches WHERE matched > 0 AND matched * 2 >= asked
        ORDER BY matched DESC, rank DESC, created_at DESC, file_id, page LIMIT ${limit}::int
      )
      SELECT memory_id AS "memoryId", file_id AS "fileId", name, page,
        CASE WHEN content_type IS NULL THEN 'photo' WHEN content_type LIKE 'audio/%' THEN 'audio' ELSE 'document' END AS kind,
        -- It would leave out what looks like a tag, and the quote has to be exact.
        replace(ts_headline(configuration, replace(text, '<', U&'\\E000'), any_word, 'StartSel="", StopSel="", MinWords=25, MaxWords=70, ShortWord=0'), U&'\\E000', '<') AS quote
      FROM chosen ORDER BY matched DESC, rank DESC, created_at DESC, file_id, page`
  }

  async count(userId: string, memoryId: string): Promise<number | null> {
    const memory = await this.db.memory.findFirst({
      where: { id: memoryId, ...visibleTo(userId, this.clock()) },
      select: { _count: { select: { documents: true } } },
    })
    return memory?._count.documents ?? null
  }

  async add(userId: string, d: Document, max: number, jobs: NewJob[]): Promise<'added' | 'taken' | 'full' | 'missing'> {
    const [, inserted] = await this.db.$transaction([
      // One at a time per memory, so two at once can't go over the limit.
      this.db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${d.memoryId}))`,
      this.db.$queryRaw<{ id: string }[]>`
        WITH saved AS (
          INSERT INTO documents (id, memory_id, key, name, content_type, size, pages, seconds, created_at)
          SELECT ${d.id}::uuid, m.id, ${d.key}, ${d.name}, ${d.contentType}, ${d.size}::int, ${d.pages}::int, ${d.seconds}::int,
            ${d.createdAt}::timestamptz
          FROM memories m
          WHERE m.id = ${d.memoryId}::uuid AND ${allows('edit', userId, this.clock())}
            AND (SELECT count(*) FROM documents o WHERE o.memory_id = m.id) < ${max}::int
          ON CONFLICT DO NOTHING
          RETURNING id, memory_id
        )${waiting(jobs, d.createdAt)}
        SELECT id FROM saved`,
    ])
    if (inserted.length === 1) return 'added'
    if (await this.db.document.findUnique({ where: { id: d.id }, select: { id: true } })) return 'taken'
    return (await this.count(userId, d.memoryId)) === null ? 'missing' : 'full'
  }

  async delete(userId: string, memoryId: string, id: string): Promise<boolean> {
    const count = await this.db.$executeRaw`
      DELETE FROM documents d USING memories m
      WHERE d.id = ${id}::uuid AND d.memory_id = ${memoryId}::uuid AND m.id = d.memory_id AND ${allows('edit', userId, this.clock())}`
    return count === 1
  }

  async readingOf(fileId: string): Promise<(Reading & { text: Page[] | null; version: string | null }) | null> {
    const row = await this.db.fileReading.findUnique({ where: { fileId } })
    return row && { ...readingOf(row), text: row.text as unknown as Page[] | null, version: row.version }
  }

  async saveReading(fileId: string, change: Parameters<ReadingRepository['saveReading']>[1]): Promise<void> {
    const { text, ...rest } = change
    await this.db.fileReading.updateMany({
      where: { fileId },
      data: { ...rest, ...(text && { text: text as unknown as Prisma.InputJsonValue }), updatedAt: this.clock() },
    })
  }

  async askAgain(memoryId: string, fileId: string, job: NewJob): Promise<void> {
    await this.db.$executeRaw`
      WITH saved AS (
        INSERT INTO file_readings (file_id, memory_id, status, updated_at)
        VALUES (${fileId}::uuid, ${memoryId}::uuid, 'waiting', ${this.clock()}::timestamptz)
        ON CONFLICT (file_id) DO UPDATE SET status = 'waiting', reason = NULL, updated_at = excluded.updated_at
        RETURNING file_id
      ) ${insertJobs([job], Prisma.sql`WHERE EXISTS (SELECT 1 FROM saved)`)}`
  }
}

/** After `saved`, with the file that was added: it will be read, if there is a job for it. */
export const waiting = (jobs: NewJob[], now: Date): Prisma.Sql =>
  jobs.length
    ? Prisma.sql`, reading AS (
        INSERT INTO file_readings (file_id, memory_id, status, updated_at)
        SELECT id, memory_id, 'waiting', ${now}::timestamptz FROM saved
        ON CONFLICT DO NOTHING
      ), asked AS (${insertJobs(jobs, Prisma.sql`WHERE EXISTS (SELECT 1 FROM saved)`)})`
    : Prisma.empty

export function documentOf(row: Prisma.DocumentGetPayload<object>): Document {
  const { id, memoryId, key, name, contentType, size, pages, seconds, createdAt } = row
  return { id, memoryId, key, name, contentType: contentType as DocumentType, size, pages, seconds, createdAt }
}

export const readingOf = ({ fileId, status, reason }: { fileId: string; status: string; reason: string | null }): Reading => ({
  fileId, status: status as Reading['status'], reason: reason as ReadingProblem | null,
})
