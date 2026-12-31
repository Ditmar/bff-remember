import type { AiCallRepository } from '../../application/ports.ts'
import type { PrismaClient } from './prisma.ts'

/** Any number: all the calls wait for each other here, so that together they never go over the budget. */
const LOCK = 7_301_118

export class PrismaAiCalls implements AiCallRepository {
  constructor(private readonly db: PrismaClient) {}

  async start({ purpose, userId, model, cost, at, taskId, step }: Parameters<AiCallRepository['start']>[0], budget: number, since: Date): Promise<string | null> {
    const [, started] = await this.db.$transaction([
      this.db.$queryRaw`SELECT pg_advisory_xact_lock(${LOCK}::bigint)::text`,
      this.db.$queryRaw<{ id: string }[]>`
        INSERT INTO ai_calls (user_id, purpose, model, cost_usd, created_at, task_id, step)
        SELECT ${userId}::uuid, ${purpose}, ${model}, ${cost}::numeric, ${at}::timestamptz, ${taskId ?? null}::uuid, ${step ?? null}::int
        WHERE (SELECT coalesce(sum(cost_usd), 0) FROM ai_calls WHERE created_at >= ${since}::timestamptz) + ${cost}::numeric <= ${budget}::numeric
        RETURNING id`,
    ])
    return started[0]?.id ?? null
  }

  async finish(id: string, { status, usage, cost, durationMs }: Parameters<AiCallRepository['finish']>[1]): Promise<void> {
    await this.db.aiCall.update({ where: { id }, data: { status, ...usage, costUsd: cost, durationMs } })
  }
}
