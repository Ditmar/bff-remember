import type { EmbeddingGenerator } from '../../application/ports.ts'

interface VoyageResponse {
  data: { index: number; embedding: number[] }[]
}

export class VoyageEmbeddings implements EmbeddingGenerator {
  /** Chosen with VOYAGE_MIN_SIMILARITY: see evaluation/search. */
  readonly minShareOfBest = 0.8

  constructor(
    private readonly apiKey: string,
    readonly model: string,
    readonly minSimilarity: number,
  ) {}

  async generate(texts: string[], kind: 'document' | 'query'): Promise<number[][]> {
    const response = await fetch('https://api.voyageai.com/v1/embeddings', {
      method: 'POST',
      headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ input: texts, model: this.model, input_type: kind, output_dimension: 1024 }),
      // Someone is waiting for a query; indexing can take longer.
      signal: AbortSignal.timeout(kind === 'query' ? 4_000 : 30_000),
    })
    // Without the response body: it could repeat private text in the logs.
    if (!response.ok) throw new Error(`Voyage responded ${response.status}`)
    const { data } = (await response.json()) as VoyageResponse
    return data.toSorted((a, b) => a.index - b.index).map((d) => d.embedding)
  }
}
