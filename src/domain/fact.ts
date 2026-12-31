import type { LoanData } from './loans.ts'

/**
 * Something known of a memory besides its words. The words are what the person
 * declared; a fact is what someone read in them, or in a photo or a document.
 */
export interface Fact {
  id: string
  /** Such as `purchase_date`. */
  kind: string
  /** Dates as 2026-12-30, amounts as "1250.00 BOB", the rest as it is written. */
  value: string
  /** The parts of the value, when it has them. Only a `loan` does. */
  data: LoanData | null
  status: FactStatus
  /** From 0 to 1. Null when nobody measured it. */
  confidence: number | null
  source: FactSource
  extractor: string
}

/**
 * `extracted`: it is written there. `inferred`: it follows from what is written,
 * and nobody said it. Neither is certain until someone confirms it.
 */
export type FactStatus = 'extracted' | 'inferred' | 'confirmed' | 'rejected'

export interface FactSource {
  /** `person`: someone said it, and no paper does. */
  type: 'text' | 'photo' | 'document' | 'audio' | 'person'
  /** Of the file. Null for the words of the memory. */
  id: string | null
  page: number | null
  /** The exact words that say it. */
  quote: string | null
}

/** One that was just read. */
export type NewFact = Omit<Fact, 'status'> & { status: 'extracted' | 'inferred' }

export const sameFact = (a: Pick<Fact, 'kind' | 'value'>, b: Pick<Fact, 'kind' | 'value'>): boolean =>
  a.kind === b.kind && a.value.toLowerCase() === b.value.toLowerCase()

/** Those that still count with other words: what was read in the old ones doesn't, unless someone decided on it. */
export const withoutText = (facts: Fact[]): Fact[] =>
  facts.filter(({ status, source }) => source.type !== 'text' || status === 'confirmed' || status === 'rejected')

/** What can be shown or used: a rejected one is only kept so that it is not proposed again. */
export const knownFacts = (facts: Fact[]): Fact[] => facts.filter(({ status }) => status !== 'rejected')

/** What a person can say of a thing by hand. */
export const sayableKinds = ['purchase_date', 'warranty_until', 'warranty_months', 'total', 'store', 'brand', 'model', 'serial_number'] as const
export type SayableKind = (typeof sayableKinds)[number]

const isDay = (value: string): boolean => {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null
  return day !== null && !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value)
}

/** Whether it can be kept as it is, so that nothing worked out from it breaks. */
export function isValidValue(kind: string, value: string): boolean {
  if (kind === 'purchase_date' || kind === 'warranty_until') return isDay(value)
  if (kind === 'warranty_months') return /^[1-9]\d{0,2}$/.test(value)
  if (kind === 'total') return /^\d{1,12}(\.\d{1,2})?( [A-Z]{3})?$/.test(value)
  return value.trim() !== ''
}

/** Of these, a memory has one at most. */
export const SINGLE_KINDS: ReadonlySet<string> = new Set(['purchase_date', 'warranty_until', 'warranty_months', 'total'])

/**
 * The kinds with more than one value, when only one can be true. What a person
 * confirmed is worth more than what was read, so it only clashes with another confirmed one.
 */
export function contradictions(facts: Fact[], onlyOne: ReadonlySet<string> = SINGLE_KINDS): string[] {
  const byKind = Map.groupBy(knownFacts(facts).filter(({ kind }) => onlyOne.has(kind)), ({ kind }) => kind)
  return [...byKind].flatMap(([kind, all]) => {
    const confirmed = all.filter(({ status }) => status === 'confirmed')
    const [first, ...rest] = confirmed.length ? confirmed : all
    return rest.some((other) => !sameFact(first!, other)) ? [kind] : []
  })
}
