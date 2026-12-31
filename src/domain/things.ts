import { contradictions, type Fact, knownFacts } from './fact.ts'
import type { Alias } from './loans.ts'
import type { Memory } from './memory.ts'
import { thingKey } from './names.ts'
import { type Warranty, warrantyOf } from './warranty.ts'

/** Something of the house, with all that is known of it: its invoice, its manual, its warranty. */
export interface Thing {
  /** Null if nobody said what it is: then its memory says it. */
  name: string | null
  /** The newest first. */
  memories: Memory[]
  /** From all of them: the invoice can say when it was bought, and the manual for how long it is covered. */
  warranty: Warranty | null
  /** The memory that says how long the warranty lasts. */
  warrantyMemoryId: string | null
  /** Kinds with several values when only one can be right. */
  conflicts: string[]
}

const OF_A_THING = new Set(['purchase_date', 'warranty_until', 'warranty_months', 'brand', 'model', 'serial_number'])
const PAPERS = new Set(['invoice', 'warranty', 'manual'])

const isWarranty = ({ kind }: Fact) => kind === 'warranty_until' || kind === 'warranty_months'

/** A note about where the keys are has an item and is not a thing of the house. A receipt of a restaurant, neither. */
function tellsOfAThing({ item, documents, facts }: Memory): boolean {
  const known = knownFacts(facts)
  if (known.some((fact) => isWarranty(fact) || (fact.kind === 'document_type' && PAPERS.has(fact.value)))) return true
  const says = known.filter(({ kind }) => OF_A_THING.has(kind))
  return says.some(({ status }) => status === 'confirmed') || (item !== null && (documents.length > 0 || says.length > 0))
}

function nameOf({ item, facts }: Memory): string | null {
  if (item) return item
  const products = knownFacts(facts).filter(({ kind }) => kind === 'product')
  const best = products.filter(({ status }) => status === 'confirmed')
  const [first, ...others] = best.length ? best : products
  // An invoice of several things is of none of them.
  return first && others.length === 0 ? first.value : null
}

/** `memories`: those that the person can see, the newest first. Names that are the same for them go together. */
export function thingsOf(memories: Memory[], aliases: Alias[] = []): Thing[] {
  const things = aliases.filter(({ kind }) => kind === 'thing')
  const called = (name: string) => things.find(({ alias }) => thingKey(alias) === thingKey(name))?.name ?? name
  const groups = new Map<string, { name: string | null; memories: Memory[] }>()
  for (const memory of memories) {
    const own = nameOf(memory)
    const name = own && called(own)
    const key = (name && thingKey(name)) || memory.id
    const group = groups.get(key) ?? { name, memories: [] }
    group.memories.push(memory)
    groups.set(key, group)
  }
  return [...groups.values()]
    .filter((group) => group.memories.some(tellsOfAThing))
    .map(({ name, memories }) => {
      const facts = memories.flatMap((memory) => memory.facts)
      const says = (kind: string) => memories.find((memory) => knownFacts(memory.facts).some((fact) => fact.kind === kind))
      return {
        name, memories,
        warranty: warrantyOf(facts),
        warrantyMemoryId: (says('warranty_until') ?? says('warranty_months'))?.id ?? null,
        conflicts: contradictions(facts),
      }
    })
}
