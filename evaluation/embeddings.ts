/** The vectors of the labelled phrases, computed as when a memory is saved and kept so that none is paid for twice. */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { EmbeddingGenerator } from '../src/application/ports.ts'
import { indexableContent } from '../src/domain/memory.ts'

/** Ignored by git. */
export const CACHE = join(import.meta.dirname, '.cache', 'embeddings')
export const MODEL = 'voyage-4'
/** What VoyageEmbeddings asks for when a memory is indexed. A test compares it with the real request. */
export const SETTINGS = { input_type: 'document', output_dimension: 1024 } as const
/** Raise it when indexableContent changes. A test fails as a reminder. */
export const PREPROCESSING = 'indexableContent-1'
/** As many as the Indexer sends in each request. */
export const BATCH = 32

const ATTEMPTS = 3
/** Voyage counts its limits per minute. */
const FIRST_WAIT = 20_000

/** https://docs.voyageai.com/docs/pricing, read on 2026-12-28. Without the 200 million free tokens of each account. */
export const PRICE = { model: MODEL, usdPerMillionTokens: 0.06 }
/** Voyage puts it before each document: https://docs.voyageai.com/reference/embeddings-api */
const PROMPT = 'Represent the document for retrieval: '

/** What would be indexed if the phrase were saved with no other details. */
export const contentOf = ({ text }: { text: string }): string =>
  indexableContent({ text, person: null, place: null, item: null })

export class VectorCache {
  constructor(
    private readonly model: string,
    private readonly directory = CACHE,
    /** Voyage gives a question another vector than a note with the same words. */
    private readonly inputType: 'document' | 'query' = SETTINGS.input_type,
  ) {}

  /** Null if it was never computed, or if the file is damaged. */
  read(content: string): number[] | null {
    const file = this.fileOf(content)
    if (!existsSync(file)) return null
    try {
      const { vector } = JSON.parse(readFileSync(file, 'utf8')) as { vector: unknown }
      return isVector(vector) ? vector : null
    } catch {
      return null
    }
  }

  /** The file doesn't include the text: it could be a phrase of the test. */
  write(content: string, vector: number[]): void {
    mkdirSync(this.directory, { recursive: true })
    const file = this.fileOf(content)
    // Renaming it at the end leaves no half-written vectors.
    writeFileSync(`${file}.tmp`, JSON.stringify({ model: this.model, ...SETTINGS, input_type: this.inputType, preprocessing: PREPROCESSING, vector }))
    renameSync(`${file}.tmp`, file)
  }

  missing(contents: string[]): string[] {
    return [...new Set(contents)].filter((content) => !this.read(content))
  }

  private fileOf(content: string): string {
    const { output_dimension } = SETTINGS
    const key = JSON.stringify([this.model, this.inputType, output_dimension, PREPROCESSING, content])
    return join(this.directory, `${createHash('sha256').update(key).digest('hex')}.json`)
  }
}

/** One vector per phrase, in the same order. It never calls the provider. */
export function readVectors(phrases: { text: string }[], cache = new VectorCache(MODEL)): number[][] {
  const vectors = phrases.map((phrase) => cache.read(contentOf(phrase)))
  const missing = vectors.filter((vector) => !vector).length
  if (missing) throw new Error(`${missing} of ${phrases.length} vectors are missing: see evaluation/embed.ts`)
  return vectors as number[][]
}

/**
 * `likely` follows Voyage's rule of thumb, 5 characters per token. `most` counts one per byte, and no token
 * is shorter than that. Both include the prompt, although Voyage doesn't say whether it charges for it.
 * The exact number needs Voyage's tokenizer: https://docs.voyageai.com/docs/tokenization
 */
export function estimateTokens(contents: string[]): { likely: number; most: number } {
  const sum = (count: (text: string) => number) => contents.reduce((total, text) => total + count(PROMPT + text), 0)
  return { likely: sum((text) => Math.ceil([...text].length / 5)), most: sum((text) => Buffer.byteLength(text)) }
}

/**
 * Computes the missing vectors and saves them after each request, so that running it again goes on from there.
 * It stops at the first batch that can't be computed.
 */
export async function generateMissing(
  contents: string[],
  generator: EmbeddingGenerator,
  cache: VectorCache,
  { wait = sleep, onBatch = () => {} }: { wait?: (ms: number) => Promise<void>; onBatch?: (done: number, total: number) => void } = {},
): Promise<number> {
  const missing = cache.missing(contents)
  for (let start = 0; start < missing.length; start += BATCH) {
    const batch = missing.slice(start, start + BATCH)
    const vectors = await withRetries(() => generator.generate(batch, SETTINGS.input_type), wait)
    // Not tried again if it is wrong: the answer has already been paid for.
    check(vectors, batch.length)
    batch.forEach((content, index) => cache.write(content, vectors[index]!))
    onBatch(start + batch.length, missing.length)
  }
  return missing.length
}

async function withRetries<T>(call: () => Promise<T>, wait: (ms: number) => Promise<void>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call()
    } catch (error) {
      if (attempt === ATTEMPTS || isRejection(error)) throw error
      await wait(FIRST_WAIT * 2 ** (attempt - 1))
    }
  }
}

/** A wrong key or request gets the same answer every time. Too many requests (429) or a timeout (408) don't. */
function isRejection(error: unknown): boolean {
  const status = Number(/^Voyage responded (\d{3})$/.exec(error instanceof Error ? error.message : '')?.[1])
  return status >= 400 && status < 500 && status !== 408 && status !== 429
}

/** VoyageEmbeddings already sorts them by position. A repeated vector means that a position came twice. */
function check(vectors: number[][], expected: number): void {
  if (vectors.length !== expected) throw new Error(`The provider returned ${vectors.length} vectors instead of ${expected}`)
  if (!vectors.every(isVector)) throw new Error(`The provider returned a vector without ${SETTINGS.output_dimension} valid numbers`)
  if (new Set(vectors.map((vector) => vector.join())).size !== expected) {
    throw new Error('The provider returned the same vector for different texts')
  }
}

function isVector(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === SETTINGS.output_dimension &&
    value.every((number) => Number.isFinite(number)) &&
    value.some((number) => number !== 0)
  )
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
