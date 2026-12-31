import type { SpaceRepository } from '../../application/ports.ts'
import type { Role, Space, SpaceKind } from '../../domain/space.ts'
import type { Prisma } from '../../generated/prisma/client.ts'
import type { PrismaClient } from './prisma.ts'

export class PrismaSpaces implements SpaceRepository {
  constructor(private readonly db: PrismaClient) {}

  async list(userId: string): Promise<Space[]> {
    const rows = await this.db.membership.findMany({ where: { userId }, include: { space: true } })
    return rows
      .map(toDomain)
      .sort((a, b) => Number(b.kind === 'personal') - Number(a.kind === 'personal') || compare(a.name ?? '', b.name ?? '') || compare(a.id, b.id))
  }

  async find(userId: string, spaceId: string): Promise<Space | null> {
    const row = await this.db.membership.findUnique({ where: { spaceId_userId: { spaceId, userId } }, include: { space: true } })
    return row && toDomain(row)
  }

  async areMembers(spaceId: string, userIds: string[]): Promise<boolean> {
    const wanted = [...new Set(userIds)]
    return (await this.db.membership.count({ where: { spaceId, userId: { in: wanted } } })) === wanted.length
  }
}

const compare = (a: string, b: string) => a.localeCompare(b)

function toDomain({ role, space }: Prisma.MembershipGetPayload<{ include: { space: true } }>): Space {
  return { id: space.id, kind: space.kind as SpaceKind, name: space.name, role: role as Role }
}
