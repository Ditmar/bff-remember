import type { CodeLimits, Identity, IdentityRepository, NewSession, StoredCode, User } from '../../application/ports.ts'
import type { PrismaClient } from './prisma.ts'

const HOUR = 60 * 60_000
const DAY = 24 * HOUR

export class PrismaIdentity implements IdentityRepository {
  constructor(private readonly db: PrismaClient) {}

  async saveCode(code: StoredCode, limits: CodeLimits): Promise<boolean> {
    const before = (ms: number) => new Date(code.createdAt.getTime() - ms)
    const [, inserted] = await this.db.$transaction([
      // One request at a time per email; released when the transaction ends.
      this.db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${code.email}))`,
      this.db.$executeRaw`
        INSERT INTO login_codes (id, email, hash, requester, expires_at, created_at)
        SELECT ${code.id}::uuid, ${code.email}, ${code.hash}, ${code.requester},
          ${code.expiresAt}::timestamptz, ${code.createdAt}::timestamptz
        FROM (
          SELECT
            count(*) AS by_email,
            count(*) FILTER (WHERE requester = ${code.requester}) AS by_requester,
            max(created_at) FILTER (WHERE requester = ${code.requester}) AS latest
          FROM login_codes
          WHERE email = ${code.email} AND created_at > ${before(HOUR)}::timestamptz
        ) recent
        WHERE by_email < ${limits.perEmailAndHour}::int
          AND by_requester < ${limits.perRequesterAndHour}::int
          AND (latest IS NULL OR latest <= ${before(limits.cooldown)}::timestamptz)`,
      // Old codes are useless and contain email addresses: don't keep them.
      this.db.loginCode.deleteMany({ where: { createdAt: { lt: before(DAY) } } }),
    ])
    return inserted === 1
  }

  async deleteCode(id: string): Promise<void> {
    await this.db.loginCode.deleteMany({ where: { id } })
  }

  async attemptCode(id: string, now: Date, maxAttempts: number) {
    const [row] = await this.db.$queryRaw<{ email: string; hash: string }[]>`
      UPDATE login_codes SET attempts = attempts + 1
      WHERE id = ${id}::uuid
        AND used_at IS NULL
        AND expires_at > ${now}::timestamptz
        AND attempts < ${maxAttempts}::int
      RETURNING email, hash`
    return row ?? null
  }

  async useCode(id: string, now: Date): Promise<boolean> {
    const { count } = await this.db.loginCode.updateMany({ where: { id, usedAt: null }, data: { usedAt: now } })
    return count === 1
  }

  async ensureVerifiedUser(email: string, now: Date): Promise<User> {
    const { emailVerifiedAt, ...user } = await this.db.user.upsert({
      where: { email },
      create: { email, emailVerifiedAt: now },
      update: {},
      select: { id: true, email: true, emailVerifiedAt: true },
    })
    if (!emailVerifiedAt) {
      await this.db.$transaction([
        this.db.user.updateMany({ where: { id: user.id }, data: { emailVerifiedAt: now } }),
        this.db.session.deleteMany({ where: { userId: user.id } }),
      ])
    }
    return user
  }

  async ensureUnverifiedUser(email: string): Promise<User | null> {
    const { emailVerifiedAt, ...user } = await this.db.user.upsert({
      where: { email },
      create: { email },
      update: {},
      select: { id: true, email: true, emailVerifiedAt: true },
    })
    return emailVerifiedAt ? null : user
  }

  async isLastOwner(id: string): Promise<boolean> {
    const orphan = await this.db.space.findFirst({
      where: {
        kind: 'organization',
        members: { some: { userId: id, role: 'owner' }, none: { userId: { not: id }, role: 'owner' } },
        AND: { members: { some: { userId: { not: id } } } },
      },
      select: { id: true },
    })
    return orphan !== null
  }

  async deleteUser(id: string): Promise<void> {
    const user = await this.db.user.findUnique({ where: { id }, select: { email: true } })
    if (!user) return
    await this.db.$transaction([
      this.db.loginCode.deleteMany({ where: { email: user.email } }),
      this.db.user.deleteMany({ where: { id } }),
    ])
  }

  async createSession(userId: string, session: NewSession): Promise<void> {
    await this.db.session.create({ data: { userId, ...session } })
  }

  async rotateSession(refreshHash: string, session: NewSession, now: Date, graceSince: Date): Promise<User | null> {
    const rotated = await this.db.session.updateManyAndReturn({
      where: { refreshHash, expiresAt: { gt: now } },
      data: { ...session, previousRefreshHash: refreshHash, rotatedAt: now },
      select: { user: { select: { id: true, email: true } } },
    })
    if (rotated[0]) return rotated[0].user

    const reused = await this.db.session.findFirst({
      where: { previousRefreshHash: refreshHash, expiresAt: { gt: now } },
      select: { id: true, rotatedAt: true, user: { select: { id: true, email: true } } },
    })
    if (!reused) return null
    if (reused.rotatedAt && reused.rotatedAt > graceSince) {
      await this.createSession(reused.user.id, session)
      return reused.user
    }
    await this.deleteSession(reused.id)
    return null
  }

  async findSession(accessHash: string, now: Date): Promise<Identity | null> {
    const session = await this.db.session.findFirst({
      where: { accessHash, accessExpiresAt: { gt: now } },
      select: { id: true, user: { select: { id: true, email: true } } },
    })
    return session && { ...session.user, sessionId: session.id }
  }

  async deleteSession(id: string): Promise<void> {
    await this.db.session.deleteMany({ where: { id } })
  }
}
