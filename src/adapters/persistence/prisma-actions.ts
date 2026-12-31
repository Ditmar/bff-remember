import type { ActionRepository, NewJob } from '../../application/ports.ts'
import type { Action } from '../../domain/action.ts'
import { Prisma, type Action as Row } from '../../generated/prisma/client.ts'
import { insertJobs } from './prisma-jobs.ts'
import type { PrismaClient } from './prisma.ts'

const toDomain = ({ claimedUntil: _, status, proposal, ...row }: Row): Action => ({
  ...row, status: status as Action['status'], proposal: proposal as Action['proposal'],
})
const json = (value: unknown) => (value === null ? Prisma.DbNull : (value as Prisma.InputJsonValue))
/** When it is over. */
const forgotten = { args: Prisma.DbNull, proposal: Prisma.DbNull, claimedUntil: null }

export class PrismaActions implements ActionRepository {
  constructor(private readonly db: PrismaClient) {}

  add({ args, proposal, ...action }: Action, close: NewJob): Promise<boolean> {
    return this.db.$transaction(async (tx) => {
      const { count } = await tx.action.createMany({ data: { ...action, args: json(args), proposal: json(proposal) }, skipDuplicates: true })
      if (count) await tx.$executeRaw(insertJobs([close]))
      return count === 1
    })
  }

  async find(userId: string, id: string): Promise<Action | null> {
    const row = await this.db.action.findUnique({ where: { id, userId } })
    return row && toDomain(row)
  }

  async findByKey(userId: string, key: string): Promise<Action | null> {
    const row = await this.db.action.findUnique({ where: { userId_key: { userId, key } } })
    return row && toDomain(row)
  }

  async list(userId: string, limit: number): Promise<Action[]> {
    return (await this.db.action.findMany({ where: { userId }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: limit })).map(toDomain)
  }

  async accept(id: string, now: Date): Promise<boolean> {
    const { count } = await this.db.action.updateMany({
      where: { id, status: 'proposed', expiresAt: { gt: now } }, data: { status: 'accepted', confirmedAt: now },
    })
    return count === 1
  }

  async claim(id: string, now: Date, claimedUntil: Date): Promise<Action | null> {
    const [row] = await this.db.action.updateManyAndReturn({
      where: { id, status: 'accepted', OR: [{ claimedUntil: null }, { claimedUntil: { lte: now } }] }, data: { claimedUntil },
    })
    return row ? toDomain(row) : null
  }

  async release(id: string): Promise<void> {
    await this.db.action.updateMany({ where: { id, status: 'accepted' }, data: { claimedUntil: null } })
  }

  async finish(id: string, end: Parameters<ActionRepository['finish']>[1], now: Date): Promise<void> {
    const from = end.status === 'cancelled' ? 'proposed' : 'accepted'
    await this.db.action.updateMany({ where: { id, status: from }, data: { ...forgotten, ...end, finishedAt: now } })
  }

  async close(id: string, now: Date): Promise<boolean> {
    const over = { ...forgotten, finishedAt: now }
    await this.db.action.updateMany({ where: { id, status: 'proposed' }, data: { ...over, status: 'expired' } })
    await this.db.action.updateMany({
      where: { id, status: 'accepted', OR: [{ claimedUntil: null }, { claimedUntil: { lte: now } }] },
      data: { ...over, status: 'failed', error: 'interrupted' },
    })
    return (await this.db.action.count({ where: { id, status: 'accepted' } })) === 0
  }
}
