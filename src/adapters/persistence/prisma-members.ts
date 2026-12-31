import type { MemberRepository, ReceivedInvitation } from '../../application/ports.ts'
import { AppError } from '../../domain/errors.ts'
import type { Group, GroupChange } from '../../domain/member.ts'
import type { SharedKind } from '../../domain/permissions.ts'
import type { Role } from '../../domain/space.ts'
import { Prisma } from '../../generated/prisma/client.ts'
import type { PrismaClient } from './prisma.ts'

type Transaction = Prisma.TransactionClient

export class PrismaMembers implements MemberRepository {
  constructor(private readonly db: PrismaClient) {}

  async isVerified(userId: string): Promise<boolean> {
    return (await this.db.user.count({ where: { id: userId, emailVerifiedAt: { not: null } } })) === 1
  }

  async create(...[{ id, kind, name }, owner, now]: Parameters<MemberRepository['create']>): Promise<boolean> {
    const created = await this.db.$queryRaw<unknown[]>`
      WITH made AS (
        INSERT INTO spaces (id, kind, name, created_by, created_at)
        VALUES (${id}::uuid, ${kind}, ${name}, ${owner.userId}::uuid, ${now}::timestamptz)
        ON CONFLICT DO NOTHING RETURNING id
      )
      SELECT id FROM made`
    if (created.length === 0) return false
    await this.db.membership.create({ data: { spaceId: id, userId: owner.userId, role: 'owner', name: owner.name, createdAt: now } })
    return true
  }

  group(spaceId: string, now: Date): Promise<Group> {
    return groupOf(this.db, spaceId, now)
  }

  async received(email: string, now: Date): Promise<ReceivedInvitation[]> {
    const rows = await this.db.invitation.findMany({
      where: { email, expiresAt: { gt: now } },
      include: { space: true, inviter: { include: { memberships: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    })
    return rows.map(({ id, space, inviter, role, expiresAt }) => ({
      id, spaceId: space.id, kind: space.kind as SharedKind, spaceName: space.name ?? '', role: role as Role, expiresAt,
      invitedBy: inviter && (inviter.memberships.find((one) => one.spaceId === space.id)?.name ?? inviter.email),
    }))
  }

  async change(spaceId: string, now: Date, decide: (group: Group) => GroupChange[]): Promise<void> {
    await this.db.$transaction(async (tx) => {
      // One at a time in each space, so that what is decided is still true when it is written.
      await tx.$queryRaw`SELECT 1 FROM spaces WHERE id = ${spaceId}::uuid FOR UPDATE`
      for (const change of decide(await groupOf(tx, spaceId, now))) await apply(tx, spaceId, change, now)
    })
  }
}

async function groupOf(db: Transaction, spaceId: string, now: Date): Promise<Group> {
  const members = await db.membership.findMany({ where: { spaceId }, include: { user: true }, orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }] })
  const invitations = await db.invitation.findMany({ where: { spaceId, expiresAt: { gt: now } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
  return {
    members: members
      .map(({ userId, name, role, departmentId, user }) => ({ userId, name, departmentId, role: role as Role, email: user.email }))
      .sort((a, b) => Number(b.role === 'owner') - Number(a.role === 'owner')),
    invitations: invitations.map(({ id, email, role, expiresAt }) => ({ id, email, role: role as Role, expiresAt })),
  }
}

async function apply(db: Transaction, spaceId: string, change: GroupChange, now: Date): Promise<void> {
  switch (change.do) {
    case 'rename':
      return void (await db.space.updateMany({ where: { id: spaceId }, data: { name: change.name } }))
    case 'setRole':
      return void (await db.membership.updateMany({ where: { spaceId, userId: change.userId }, data: { role: change.role } }))
    case 'setName':
      return void (await db.membership.updateMany({ where: { spaceId, userId: change.userId }, data: { name: change.name } }))
    case 'setDepartment': {
      const { userId, departmentId } = change
      if (departmentId && !(await db.department.count({ where: { id: departmentId, spaceId } }))) throw new AppError('not_found', "We couldn't find that department.")
      return void (await db.membership.updateMany({ where: { spaceId, userId }, data: { departmentId } }))
    }
    case 'join':
      return void (await db.membership.create({ data: { spaceId, ...change.member, createdAt: now } }))
    case 'uninvite':
      return void (await db.invitation.deleteMany({ where: { id: change.id, spaceId } }))
    case 'invite': {
      const { id, email, role, expiresAt } = change.invitation
      await db.invitation.deleteMany({ where: { spaceId, email } })
      return void (await db.invitation.create({ data: { id, spaceId, email, role, expiresAt, invitedBy: change.by, createdAt: now } }))
    }
    case 'remove': {
      const { userId } = change
      const others = await db.membership.count({ where: { spaceId, userId: { not: userId } } })
      // Nobody else would ever see them, not even who wrote them. Of the last person, everything: the space goes too.
      const theirs = others ? { OR: [{ visibility: { not: 'space' } }, { sharedUntil: { not: null } }] } : {}
      const ids = (await db.memory.findMany({ where: { spaceId, userId, ...theirs }, select: { id: true } })).map(({ id }) => id)
      await db.memoryShare.deleteMany({ where: { memoryId: { in: ids } } })
      await db.memory.updateMany({ where: { id: { in: ids } }, data: { spaceId: userId, visibility: 'space', sharedUntil: null } })
      await db.membership.deleteMany({ where: { spaceId, userId } })
    }
  }
}

