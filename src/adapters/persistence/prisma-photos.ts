import type { Clock, NewJob, PhotoDeletionQueue, PhotoRepository } from '../../application/ports.ts'
import type { ImageType, Photo } from '../../domain/photo.ts'
import type { Prisma } from '../../generated/prisma/client.ts'
import { allows, visibleTo } from './access.ts'
import { waiting } from './prisma-documents.ts'
import type { PrismaClient } from './prisma.ts'

export class PrismaPhotos implements PhotoRepository, PhotoDeletionQueue {
  constructor(
    private readonly db: PrismaClient,
    private readonly clock: Clock = () => new Date(),
  ) {}

  async find(userId: string, id: string): Promise<{ photo: Photo; isVisible: boolean } | null> {
    const row = await this.db.photo.findUnique({ where: { id } })
    return row && { photo: photoOf(row), isVisible: (await this.count(userId, row.memoryId)) !== null }
  }

  async count(userId: string, memoryId: string): Promise<number | null> {
    const memory = await this.db.memory.findFirst({
      where: { id: memoryId, ...visibleTo(userId, this.clock()) },
      select: { _count: { select: { photos: true } } },
    })
    return memory?._count.photos ?? null
  }

  async add(userId: string, photo: Photo, max: number, jobs: NewJob[] = []): Promise<'added' | 'taken' | 'full' | 'missing'> {
    const [, inserted] = await this.db.$transaction([
      // One photo at a time per memory, so two at once can't go over the limit.
      this.db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${photo.memoryId}))`,
      this.db.$queryRaw<{ id: string }[]>`
        WITH saved AS (
        INSERT INTO photos (id, memory_id, key, content_type, size, created_at)
        SELECT ${photo.id}::uuid, m.id, ${photo.key}, ${photo.contentType}, ${photo.size}::int,
          ${photo.createdAt}::timestamptz
        FROM memories m
        WHERE m.id = ${photo.memoryId}::uuid AND ${allows('edit', userId, this.clock())}
          AND (SELECT count(*) FROM photos p WHERE p.memory_id = m.id) < ${max}::int
        ON CONFLICT DO NOTHING
        RETURNING id, memory_id
        )${waiting(jobs, photo.createdAt)}
        SELECT id FROM saved`,
    ])
    if (inserted.length === 1) return 'added'
    if (await this.db.photo.findUnique({ where: { id: photo.id }, select: { id: true } })) return 'taken'
    return (await this.count(userId, photo.memoryId)) === null ? 'missing' : 'full'
  }

  async delete(userId: string, memoryId: string, id: string): Promise<boolean> {
    const count = await this.db.$executeRaw`
      DELETE FROM photos p USING memories m
      WHERE p.id = ${id}::uuid AND p.memory_id = ${memoryId}::uuid AND m.id = p.memory_id
        AND ${allows('edit', userId, this.clock())}`
    return count === 1
  }

  async queue(key: string): Promise<void> {
    await this.db.photoDeletion.createMany({ data: [{ key }], skipDuplicates: true })
  }

  claim(limit: number, now: Date, claimedUntil: Date): Promise<{ key: string; attempts: number }[]> {
    return this.db.$queryRaw`
      UPDATE photo_deletions SET next_attempt_at = ${claimedUntil}::timestamptz, attempts = attempts + 1
      WHERE key IN (
        SELECT key FROM photo_deletions
        -- New ones are due at once, whatever the clocks of the database and the server say.
        WHERE attempts = 0 OR next_attempt_at <= ${now}::timestamptz
        ORDER BY next_attempt_at
        LIMIT ${limit}::int
        FOR UPDATE SKIP LOCKED
      )
      RETURNING key, attempts`
  }

  async done(key: string): Promise<void> {
    await this.db.photoDeletion.deleteMany({ where: { key } })
  }

  async retryLater(key: string, nextAttempt: Date): Promise<void> {
    await this.db.photoDeletion.updateMany({
      where: { key },
      data: { nextAttemptAt: nextAttempt },
    })
  }
}

export function photoOf(row: Prisma.PhotoGetPayload<object>): Photo {
  return {
    id: row.id,
    memoryId: row.memoryId,
    key: row.key,
    contentType: row.contentType as ImageType,
    size: row.size,
    createdAt: row.createdAt,
  }
}
