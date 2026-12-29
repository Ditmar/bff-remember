import type { EmbeddingGenerator } from '../../application/ports.ts'

const DIMENSIONS = 1024

/**
 * For development and tests, without a key or a network. It compares pieces of
 * words, not meanings: "ladders" finds "ladder", but "steps" does not.
 */
export class LocalEmbeddings implements EmbeddingGenerator {
  readonly model = 'local-trigrams-1'
  readonly minSimilarity = 0.3
  /** Sharing pieces of words says little about how much closer the best one is. */
  readonly minShareOfBest = 0

  async generate(texts: string[]): Promise<number[][]> {
    return texts.map(vectorize)
  }
}

function vectorize(text: string): number[] {
  const vector = new Array<number>(DIMENSIONS).fill(0)
  const clean = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  for (const word of clean.match(/[\p{L}\p{N}]{4,}/gu) ?? []) {
    for (let i = 0; i <= word.length - 3; i++) {
      const position = hash(word.slice(i, i + 3)) % DIMENSIONS
      vector[position] = (vector[position] ?? 0) + 1
    }
  }
  const norm = Math.hypot(...vector)
  // Without long words, it only matches the same text. The zero vector has no cosine.
  if (norm === 0) vector[hash(clean) % DIMENSIONS] = 1
  return vector.map((x) => x / (norm || 1))
}

function hash(text: string): number {
  let h = 2166136261
  for (const c of text) h = Math.imul(h ^ (c.codePointAt(0) ?? 0), 16777619)
  return h >>> 0
}
