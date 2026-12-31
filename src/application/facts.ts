import { randomUUID } from 'node:crypto'
import { AppError } from '../domain/errors.ts'
import { type Fact, isValidValue, knownFacts, sameFact, type SayableKind } from '../domain/fact.ts'
import { type LoanData, showLoan } from '../domain/loans.ts'
import type { Memory } from '../domain/memory.ts'
import type { Memories } from './memories.ts'
import type { FactRepository } from './ports.ts'

/** What is right, when what was read is not. A loan has parts; the rest, only a value. */
export interface Correction {
  value?: string | undefined
  thing?: string | undefined
  person?: string | undefined
}

/** What was read in a memory is a proposal until a person says that it is right. */
export class Facts {
  constructor(
    private readonly repository: FactRepository,
    private readonly memories: Memories,
  ) {}

  /** It can be repeated. */
  confirm(userId: string, memoryId: string, id: string, right: Correction = {}): Promise<Memory> {
    return this.resolve(userId, memoryId, id, 'confirmed', right)
  }

  reject(userId: string, memoryId: string, id: string): Promise<Memory> {
    return this.resolve(userId, memoryId, id, 'rejected')
  }

  /** What someone knows and no paper says. The last thing said is what counts. */
  async say(userId: string, memoryId: string, kind: SayableKind, value: string): Promise<Memory> {
    checkValue(kind, value)
    const { memory } = await this.memories.getTo('edit', userId, memoryId)
    const known = knownFacts(memory.facts).filter((fact) => fact.kind === kind)
    const same = known.find((fact) => sameFact(fact, { kind, value }))
    if (!same) await this.repository.say(userId, memoryId, randomUUID(), { kind, value })
    else if (same.status !== 'confirmed') await this.repository.resolve(userId, memoryId, same.id, 'confirmed')
    // One that was right until now would clash with this one.
    for (const { id, status } of known) {
      if (id !== same?.id && status === 'confirmed') await this.repository.resolve(userId, memoryId, id, 'rejected')
    }
    return this.memories.get(userId, memoryId)
  }

  private async resolve(userId: string, memoryId: string, id: string, status: 'confirmed' | 'rejected', right: Correction = {}): Promise<Memory> {
    const { memory } = await this.memories.getTo('edit', userId, memoryId)
    const fact = memory.facts.find((one) => one.id === id)
    if (!fact || !(await this.repository.resolve(userId, memoryId, id, status, corrected(fact, right)))) {
      throw new AppError('not_found', "We couldn't find that detail. The memory may have changed.")
    }
    return this.memories.get(userId, memoryId)
  }
}

function corrected({ kind, data }: Fact, { value, thing, person }: Correction): { value: string; data: LoanData | null } | undefined {
  if (kind === 'loan' && data) {
    if (value !== undefined) throw new AppError('invalid_input', 'Say the thing or the person of the loan.')
    if (thing === undefined && person === undefined) return undefined
    const right = { ...data, ...(thing !== undefined && { thing }), ...(person !== undefined && { person }) }
    return { value: showLoan(right), data: right }
  }
  if (thing !== undefined || person !== undefined) throw new AppError('invalid_input', 'Only a loan has a thing and a person.')
  if (value === undefined) return undefined
  checkValue(kind, value)
  return { value, data: null }
}

function checkValue(kind: string, value: string): void {
  if (!isValidValue(kind, value)) throw new AppError('invalid_input', 'Check the information.', { value: 'It is not valid.' })
}
