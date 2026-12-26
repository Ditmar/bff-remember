import type { FlagRepository } from '../../application/ports.ts'
import type { PrismaClient } from './prisma.ts'

export class PrismaFlags implements FlagRepository {
  constructor(private readonly db: PrismaClient) {}

  async changed(): Promise<Map<string, boolean>> {
    const rows = await this.db.featureFlag.findMany({ select: { key: true, enabled: true } })
    return new Map(rows.map((row) => [row.key, row.enabled]))
  }

  async set(key: string, enabled: boolean, now: Date): Promise<void> {
    const data = { enabled, updatedAt: now }
    await this.db.featureFlag.upsert({ where: { key }, create: { key, ...data }, update: data })
  }

  async reset(key: string): Promise<void> {
    await this.db.featureFlag.deleteMany({ where: { key } })
  }
}
