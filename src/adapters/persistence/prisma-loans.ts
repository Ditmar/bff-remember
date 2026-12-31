import type { Clock, LoanRepository, Place } from '../../application/ports.ts'
import { AppError } from '../../domain/errors.ts'
import type { Alias, LoanData, LoanNote } from '../../domain/loans.ts'
import { visibleTo } from './access.ts'
import type { PrismaClient } from './prisma.ts'

export class PrismaLoans implements LoanRepository {
  constructor(
    private readonly db: PrismaClient,
    private readonly clock: Clock = () => new Date(),
  ) {}

  async notes({ userId, spaceId }: Place): Promise<LoanNote[]> {
    const rows = await this.db.memoryFact.findMany({
      where: { kind: 'loan', status: { not: 'rejected' }, memory: visibleTo(userId, this.clock(), spaceId) },
      include: { memory: { select: { userId: true, createdAt: true, text: true } } },
    })
    return rows
      // Someone confirmed it, and then wrote other words.
      .filter(({ source, quote, memory }) => source !== 'text' || quote === null || memory.text.includes(quote))
      .map(({ id, memoryId, status, data, memory }) => ({
        memoryId,
        factId: id,
        authorId: memory.userId,
        at: memory.createdAt,
        confirmed: status === 'confirmed',
        data: data as unknown as LoanData,
      }))
  }

  async people({ userId, spaceId }: Place): Promise<string[]> {
    const rows = await this.db.memory.findMany({
      where: { ...visibleTo(userId, this.clock(), spaceId), person: { not: null } },
      select: { person: true },
      distinct: ['person'],
    })
    return rows.flatMap(({ person }) => person ?? [])
  }

  async aliases({ userId, spaceId }: Place): Promise<(Alias & { id: string })[]> {
    const rows = await this.db.alias.findMany({ where: { userId, spaceId }, orderBy: [{ kind: 'asc' }, { alias: 'asc' }] })
    return rows.map(({ id, kind, alias, name }) => ({ id, kind: kind as Alias['kind'], alias, name }))
  }

  async setAlias({ userId, spaceId }: Place, id: string, { kind, alias, name }: Alias): Promise<Alias & { id: string }> {
    const saved = await this.db.alias.upsert({
      where: { userId_spaceId_kind_alias: { userId, spaceId, kind, alias } },
      create: { id, userId, spaceId, kind, alias, name },
      update: { name },
    })
    return { id: saved.id, kind, alias, name }
  }

  async removeAlias(userId: string, id: string): Promise<void> {
    const { count } = await this.db.alias.deleteMany({ where: { id, userId } })
    if (count === 0) throw new AppError('not_found', "We couldn't find that name.")
  }
}
