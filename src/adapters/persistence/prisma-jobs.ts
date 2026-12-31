import type { Job, JobQueue, NewJob } from '../../application/ports.ts'
import { Prisma } from '../../generated/prisma/client.ts'
import type { PrismaClient } from './prisma.ts'

/**
 * To write jobs in the same statement as what causes them: `from` is what it saved.
 * One that was already waiting starts over, and if it is being done, it is done again.
 */
export const insertJobs = (jobs: NewJob[], from: Prisma.Sql = Prisma.empty): Prisma.Sql => {
  const rows = jobs.map(({ kind, key, payload, userId, runAt }) => ({ kind, key, payload, user_id: userId, run_at: runAt }))
  return Prisma.sql`
    INSERT INTO jobs (kind, key, payload, user_id, run_at)
    SELECT j.kind, j.key, j.payload, j.user_id, j.run_at
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS j(kind text, key text, payload jsonb, user_id uuid, run_at timestamptz)
    ${from}
    ON CONFLICT (kind, key) DO UPDATE
    SET payload = excluded.payload, user_id = excluded.user_id, run_at = excluded.run_at,
      version = jobs.version + 1, attempts = 0, failed_at = NULL, error = NULL`
}

export class PrismaJobs implements JobQueue {
  constructor(private readonly db: PrismaClient) {}

  async add(jobs: NewJob[]): Promise<void> {
    if (jobs.length) await this.db.$executeRaw(insertJobs(jobs))
  }

  claim(kinds: string[], limit: number, now: Date, claimedUntil: Date): Promise<Job[]> {
    return this.db.$queryRaw<Job[]>`
      UPDATE jobs SET run_at = ${claimedUntil}::timestamptz, attempts = attempts + 1
      WHERE id IN (
        SELECT id FROM jobs
        WHERE failed_at IS NULL AND run_at <= ${now}::timestamptz AND kind = ANY (${kinds}::text[])
        ORDER BY run_at
        LIMIT ${limit}::int
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, kind, key, payload, user_id AS "userId", version, attempts`
  }

  /** If it was asked for again meanwhile, it stays. */
  async done({ id, version }: Job): Promise<void> {
    await this.db.job.deleteMany({ where: { id, version } })
  }

  async retryLater({ id, version }: Job, error: string, runAt: Date): Promise<void> {
    await this.db.job.updateMany({ where: { id, version }, data: { runAt, error } })
  }

  async fail({ id, version }: Job, error: string, now: Date): Promise<void> {
    await this.db.job.updateMany({ where: { id, version }, data: { failedAt: now, error } })
  }
}
