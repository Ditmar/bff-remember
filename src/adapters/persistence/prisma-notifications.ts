import type { Device, DeviceRepository, NewJob, NotificationRepository } from '../../application/ports.ts'
import { Prisma } from '../../generated/prisma/client.ts'
import { seenByMember } from './access.ts'
import { insertJobs } from './prisma-jobs.ts'
import { repeatOf } from './prisma-memories.ts'
import type { PrismaClient } from './prisma.ts'

export class PrismaNotifications implements NotificationRepository, DeviceRepository {
  constructor(private readonly db: PrismaClient) {}

  async save(userId: string, sessionId: string, { token, platform, timeZone, language, showsContent }: Device, now: Date): Promise<void> {
    // The phone had another session, maybe of someone else: it is no longer theirs.
    await this.db.$transaction([
      this.db.device.deleteMany({ where: { pushToken: token, sessionId: { not: sessionId } } }),
      this.db.$executeRaw`
        INSERT INTO devices (session_id, user_id, push_token, platform, time_zone, language, shows_content, updated_at)
        SELECT id, user_id, ${token}, ${platform}, ${timeZone}, ${language}, ${showsContent}::boolean, ${now}::timestamptz
        FROM sessions WHERE id = ${sessionId}::uuid AND user_id = ${userId}::uuid
        ON CONFLICT (session_id) DO UPDATE SET push_token = excluded.push_token, platform = excluded.platform,
          time_zone = excluded.time_zone, language = excluded.language, shows_content = excluded.shows_content, updated_at = excluded.updated_at`,
    ])
  }

  async remove(sessionId: string): Promise<void> {
    await this.db.device.deleteMany({ where: { sessionId } })
  }

  async due(now: Date): ReturnType<NotificationRepository['due']> {
    // Two days around: a day without a time is not at the same moment for everyone.
    const rows = await this.db.$queryRaw<(Omit<Awaited<ReturnType<NotificationRepository['due']>>[number], 'repeat'> & { repeat: unknown })[]>`
      SELECT m.id AS "memoryId", ms.user_id AS "userId", m.due_at AS "dueAt", m.due_has_time AS "hasTime", m.due_repeat AS repeat, d.time_zone AS "timeZone"
      FROM memories m
      JOIN spaces s ON s.id = m.space_id AND s.kind <> 'personal'
      JOIN memberships ms ON ms.space_id = m.space_id
      ${phoneOf(now)}
      WHERE m.is_task AND m.completed_at IS NULL
        -- A series goes on even if one of them was missed.
        AND (m.due_at > ${now}::timestamptz - interval '1 day' OR m.due_repeat IS NOT NULL) AND m.due_at < ${now}::timestamptz + interval '2 days'
        AND ${seenByMember(now)}
        -- At work, what everyone can see is not for everyone to do.
        AND (s.kind = 'household' OR m.user_id = ms.user_id OR m.visibility = 'selected')`
    return rows.map((row) => ({ ...row, repeat: repeatOf(row.repeat) }))
  }

  withWarranties(now: Date): ReturnType<NotificationRepository['withWarranties']> {
    return this.db.$queryRaw`
      SELECT DISTINCT ms.user_id AS "userId", ms.space_id AS "spaceId", d.time_zone AS "timeZone"
      FROM memory_facts f
      JOIN memories m ON m.id = f.memory_id
      JOIN spaces s ON s.id = m.space_id AND s.kind <> 'organization'
      JOIN memberships ms ON ms.space_id = m.space_id
      ${phoneOf(now)}
      WHERE f.kind IN ('warranty_until', 'warranty_months') AND f.status <> 'rejected' AND ${seenByMember(now)}`
  }

  async add(notifications: Parameters<NotificationRepository['add']>[0], jobKind: string, now: Date): Promise<number> {
    // The job is written in the same statement, so that none is left without it.
    const added = await this.db.$queryRaw<{ id: string }[]>`
      WITH added AS (
        INSERT INTO notifications (user_id, memory_id, kind, key, created_at)
        SELECT n."userId", n."memoryId", n.kind, n.key, ${now}::timestamptz
        FROM jsonb_to_recordset(${JSON.stringify(notifications)}::jsonb) AS n("userId" uuid, "memoryId" uuid, kind text, key text)
        WHERE EXISTS (SELECT 1 FROM memories m WHERE m.id = n."memoryId")
        ON CONFLICT DO NOTHING
        RETURNING id
      ), asked AS (
        INSERT INTO jobs (kind, key, payload, run_at)
        SELECT ${jobKind}, id::text, jsonb_build_object('id', id), ${now}::timestamptz FROM added
      )
      SELECT id FROM added`
    return added.length
  }

  async find(id: string): ReturnType<NotificationRepository['find']> {
    return this.db.notification.findUnique({ where: { id }, select: { userId: true, memoryId: true, kind: true, key: true, createdAt: true } })
  }

  async phones(userId: string, notificationId: string, now: Date): Promise<Pick<Device, 'token' | 'language' | 'showsContent'>[]> {
    const devices = await this.db.device.findMany({ where: { userId, session: { expiresAt: { gt: now } } } })
    const reached = await this.db.delivery.findMany({ where: { notificationId }, select: { pushToken: true } })
    const done = new Set(reached.map(({ pushToken }) => pushToken))
    return devices.filter(({ pushToken }) => !done.has(pushToken)).map(({ pushToken, language, showsContent }) => ({ token: pushToken, language: language as Device['language'], showsContent }))
  }

  async sent(notificationId: string, deliveries: { token: string; ticket: string }[], checkKind: string, checkAt: Date): Promise<void> {
    if (deliveries.length === 0) return
    await this.db.$transaction([
      this.db.delivery.createMany({ data: deliveries.map(({ token, ticket }) => ({ notificationId, pushToken: token, ticket })), skipDuplicates: true }),
      this.db.$executeRaw(insertJobs([jobOf(checkKind, notificationId, checkAt)])),
    ])
  }

  async tickets(notificationId: string): Promise<{ token: string; ticket: string }[]> {
    const rows = await this.db.delivery.findMany({ where: { notificationId, ticket: { not: null } } })
    return rows.map(({ pushToken, ticket }) => ({ token: pushToken, ticket: ticket! }))
  }

  async forgetPhones(tokens: string[]): Promise<void> {
    await this.db.device.deleteMany({ where: { pushToken: { in: tokens } } })
  }
}

/** The last one that each member, `ms`, used. It says where they are. */
const phoneOf = (now: Date) => Prisma.sql`
  CROSS JOIN LATERAL (
    SELECT d.time_zone FROM devices d JOIN sessions se ON se.id = d.session_id AND se.expires_at > ${now}::timestamptz
    WHERE d.user_id = ms.user_id ORDER BY d.updated_at DESC LIMIT 1
  ) d`

const jobOf = (kind: string, id: string, runAt: Date): NewJob => ({ kind, key: id, payload: { id }, userId: null, runAt })
