import type { SpaceRepository } from '../../application/ports.ts'
import type { Role, Space, SpaceKind } from '../../domain/space.ts'
import { Prisma } from '../../generated/prisma/client.ts'
import type { PrismaClient } from './prisma.ts'

/** True in SQL if the person is in the space. It is asked in each query, so that leaving a space works at once. */
export const isMember = (userId: string, space: Prisma.Sql): Prisma.Sql =>
  Prisma.sql`EXISTS (SELECT 1 FROM memberships WHERE memberships.space_id = ${space} AND memberships.user_id = ${userId}::uuid)`

/** The same for Prisma: the memories of the spaces of that person, or of one of them. */
export const memoriesOf = (userId: string, spaceId?: string) =>
  ({ ...(spaceId !== undefined && { spaceId }), space: { members: { some: { userId } } } }) satisfies Prisma.MemoryWhereInput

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
}

const compare = (a: string, b: string) => a.localeCompare(b)

function toDomain({ role, space }: Prisma.MembershipGetPayload<{ include: { space: true } }>): Space {
  return { id: space.id, kind: space.kind as SpaceKind, name: space.name, role: role as Role }
}
