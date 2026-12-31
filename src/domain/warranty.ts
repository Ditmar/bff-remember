import { contradictions, type Fact, knownFacts } from './fact.ts'

export interface Warranty {
  /** The last day, as 2028-01-03. Null if it can't be known yet. */
  until: string | null
  /** People confirmed all that it comes from. */
  certain: boolean
  /** What has to be asked. */
  missing: 'purchase_date' | null
}

/** With the same day, or the last one of a shorter month. */
export function addMonths(date: string, months: number): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number]
  const last = new Date(Date.UTC(year, month - 1 + months + 1, 0))
  last.setUTCDate(Math.min(day, last.getUTCDate()))
  return last.toISOString().slice(0, 10)
}

/** Null if nothing says that there is one, or if what is said clashes: then it is asked before calculating. */
export function warrantyOf(facts: Fact[]): Warranty | null {
  const clashes = new Set(contradictions(facts))
  const best = (kind: string): Fact | undefined => {
    const all = knownFacts(facts).filter((fact) => fact.kind === kind)
    return all.find(({ status }) => status === 'confirmed') ?? all[0]
  }
  const [until, months, purchase] = [best('warranty_until'), best('warranty_months'), best('purchase_date')]
  if (clashes.has('warranty_until')) return null
  if (until) return { until: until.value, certain: until.status === 'confirmed', missing: null }
  if (!months || clashes.has('warranty_months') || clashes.has('purchase_date')) return null
  if (!purchase) return { until: null, certain: false, missing: 'purchase_date' }
  return {
    until: addMonths(purchase.value, Number(months.value)),
    certain: months.status === 'confirmed' && purchase.status === 'confirmed',
    missing: null,
  }
}
