import type { Clock, FactRepository } from '../../application/ports.ts'
import type { Fact, FactSource, FactStatus, NewFact } from '../../domain/fact.ts'
import { Prisma } from '../../generated/prisma/client.ts'
import { allows } from './access.ts'
import type { PrismaClient } from './prisma.ts'

export class PrismaFacts implements FactRepository {
  constructor(
    private readonly db: PrismaClient,
    private readonly clock: Clock = () => new Date(),
  ) {}

  async replaceRead(memoryId: string, revision: number, source: Pick<FactSource, 'type' | 'id'>, facts: NewFact[]): Promise<boolean> {
    const now = this.clock()
    const rows = facts.map((f) => ({ ...f, source_type: f.source.type, source_id: f.source.id, page: f.source.page, quote: f.source.quote }))
    const [current] = await this.db.$transaction([
      // Locked, so that nobody changes its words meanwhile.
      this.db.$queryRaw<unknown[]>`SELECT 1 FROM memories WHERE id = ${memoryId}::uuid AND revision = ${revision}::int FOR UPDATE`,
      this.db.$executeRaw`
        DELETE FROM memory_facts f USING memories m
        WHERE m.id = ${memoryId}::uuid AND m.revision = ${revision}::int AND f.memory_id = m.id
          AND f.status IN ('extracted', 'inferred')
          AND f.source = ${source.type} AND f.source_id IS NOT DISTINCT FROM ${source.id}::uuid`,
      this.db.$executeRaw`
        INSERT INTO memory_facts (id, memory_id, kind, value, status, confidence, source, source_id, page, quote, extractor, revision, created_at)
        SELECT f.id, m.id, f.kind, f.value, f.status, f.confidence, f.source_type, f.source_id, f.page, f.quote, f.extractor, m.revision, ${now}::timestamptz
        FROM memories m, jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
          AS f(id uuid, kind text, value text, status text, confidence real, source_type text, source_id uuid, page int, quote text, extractor text)
        WHERE m.id = ${memoryId}::uuid AND m.revision = ${revision}::int
          -- What someone already confirmed or rejected is not proposed again.
          AND NOT EXISTS (
            SELECT 1 FROM memory_facts o WHERE o.memory_id = m.id AND o.kind = f.kind AND lower(o.value) = lower(f.value)
          )
        ON CONFLICT DO NOTHING`,
    ])
    return current.length === 1
  }

  async resolve(userId: string, memoryId: string, id: string, status: 'confirmed' | 'rejected', value?: string): Promise<boolean> {
    const now = this.clock()
    const count = await this.db.$executeRaw`
      UPDATE memory_facts f
      SET status = ${status}, resolved_by = ${userId}::uuid, resolved_at = ${now}::timestamptz${value === undefined ? Prisma.empty : Prisma.sql`, value = ${value}`}
      FROM memories m
      WHERE f.id = ${id}::uuid AND f.memory_id = ${memoryId}::uuid AND m.id = f.memory_id AND ${allows('edit', userId, now)}`
    return count === 1
  }
}

export function factOf(row: Prisma.MemoryFactGetPayload<object>): Fact {
  return {
    id: row.id,
    kind: row.kind,
    value: row.value,
    status: row.status as FactStatus,
    confidence: row.confidence,
    source: { type: row.source as FactSource['type'], id: row.sourceId, page: row.page, quote: row.quote },
    extractor: row.extractor,
  }
}
