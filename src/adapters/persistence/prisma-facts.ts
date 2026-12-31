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
        INSERT INTO memory_facts (id, memory_id, kind, value, data, status, confidence, source, source_id, page, quote, extractor, revision, created_at)
        SELECT f.id, m.id, f.kind, f.value, f.data, f.status, f.confidence, f.source_type, f.source_id, f.page, f.quote, f.extractor, m.revision, ${now}::timestamptz
        FROM memories m, jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
          AS f(id uuid, kind text, value text, data jsonb, status text, confidence real, source_type text, source_id uuid, page int, quote text, extractor text)
        WHERE m.id = ${memoryId}::uuid AND m.revision = ${revision}::int
          -- What someone already confirmed or rejected is not proposed again.
          AND NOT EXISTS (
            SELECT 1 FROM memory_facts o WHERE o.memory_id = m.id AND o.kind = f.kind AND lower(f.value) IN (lower(o.value), lower(o.read_value))
          )
        ON CONFLICT DO NOTHING`,
    ])
    return current.length === 1
  }

  async say(userId: string, memoryId: string, id: string, { kind, value }: Pick<Fact, 'kind' | 'value'>): Promise<void> {
    const now = this.clock()
    await this.db.$executeRaw`
      INSERT INTO memory_facts (id, memory_id, kind, value, status, source, extractor, revision, resolved_by, resolved_at, created_at)
      SELECT ${id}::uuid, m.id, ${kind}, ${value}, 'confirmed', 'person', 'person', m.revision, ${userId}::uuid, ${now}::timestamptz, ${now}::timestamptz
      FROM memories m WHERE m.id = ${memoryId}::uuid AND ${allows('edit', userId, now)}`
  }

  async resolve(...[userId, memoryId, id, status, right]: Parameters<FactRepository['resolve']>): Promise<boolean> {
    const now = this.clock()
    // What was read stays, so that it is not proposed again.
    const correct = right
      ? Prisma.sql`, value = ${right.value}, data = ${right.data && JSON.stringify(right.data)}::jsonb, read_value = coalesce(f.read_value, f.value)`
      : Prisma.empty
    const count = await this.db.$executeRaw`
      UPDATE memory_facts f
      SET status = ${status}, resolved_by = ${userId}::uuid, resolved_at = ${now}::timestamptz${correct}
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
    data: row.data as Fact['data'],
    status: row.status as FactStatus,
    confidence: row.confidence,
    source: { type: row.source as FactSource['type'], id: row.sourceId, page: row.page, quote: row.quote },
    extractor: row.extractor,
  }
}
