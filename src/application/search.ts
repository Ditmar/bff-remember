import { highlight, type Range } from '../domain/highlight.ts'
import type { Memory } from '../domain/memory.ts'
import type { EmbeddingGenerator, Logger, MemoryRepository, Place, SearchFilter } from './ports.ts'

export interface SearchResponse {
  /** "keywords" when searching by meaning was not possible. */
  mode: 'meaning' | 'keywords'
  results: { memory: Memory; highlights: Range[] }[]
}

const CANDIDATES = 50
/** Usual constant for reciprocal rank fusion. */
const K = 60

export class Search {
  constructor(
    private readonly repository: MemoryRepository,
    private readonly embeddings: EmbeddingGenerator,
    private readonly logger: Logger,
  ) {}

  async find(place: Place, query: string, limit: number, filter: SearchFilter = {}): Promise<SearchResponse> {
    const byMeaning = await this.byMeaning(place, query, filter)
    // With meaning, sharing one word says nothing. Without it, words are all there is.
    const also = byMeaning ? 'notIndexed' : 'closest'
    const byKeywords = await this.repository.searchByKeywords(place, query, { also, limit: CANDIDATES, filter })
    const memories = fuse(byMeaning ?? [], byKeywords).slice(0, limit)
    return {
      mode: byMeaning ? 'meaning' : 'keywords',
      results: memories.map((memory) => ({ memory, highlights: highlight(query, memory) })),
    }
  }

  /** Returns null if the provider fails: keyword search still works. */
  private async byMeaning(place: Place, query: string, filter: SearchFilter): Promise<Memory[] | null> {
    let vector: number[] | undefined
    try {
      ;[vector] = await this.embeddings.generate([query], 'query')
    } catch (err) {
      this.logger.error({ err }, 'Could not search by meaning; using keywords only')
    }
    if (!vector) return null
    const { model, minSimilarity, minShareOfBest } = this.embeddings
    return this.repository.searchByMeaning(place, { vector, model, minSimilarity, minShareOfBest, limit: CANDIDATES, filter })
  }
}

/** Merges the lists by position, since their scores are not comparable. */
export function fuse(...lists: Memory[][]): Memory[] {
  const scores = new Map<string, { memory: Memory; total: number }>()
  for (const list of lists) {
    list.forEach((memory, position) => {
      const previous = scores.get(memory.id)?.total ?? 0
      scores.set(memory.id, { memory, total: previous + 1 / (K + position + 1) })
    })
  }
  return [...scores.values()].sort((a, b) => b.total - a.total).map((s) => s.memory)
}
