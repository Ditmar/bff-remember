import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  BATCH, contentOf, estimateTokens, generateMissing, MODEL, PREPROCESSING, readVectors, SETTINGS, VectorCache,
} from '../evaluation/embeddings.ts'
import { VoyageEmbeddings } from '../src/adapters/embeddings/voyage.ts'
import { indexableContent } from '../src/domain/memory.ts'

/* The provider is always simulated: these tests never use the network or the real cache. */

let directory: string
let cache: VectorCache
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'embeddings-'))
  cache = new VectorCache(MODEL, directory)
})
afterEach(() => {
  vi.unstubAllGlobals()
  rmSync(directory, { recursive: true })
})

const texts = (count: number) => Array.from({ length: count }, (_, i) => `made-up phrase ${i}`)
/** A different vector for each phrase, so that a mix-up shows. */
const vectorOf = (text: string) => {
  const vector = new Array<number>(SETTINGS.output_dimension).fill(0)
  vector[Number(text.split(' ').at(-1))] = 1
  return vector
}

/** Answers each call with the next step, or correctly when there are none left. */
function simulated(...steps: ((batch: string[]) => number[][])[]) {
  const calls: string[][] = []
  return {
    model: MODEL,
    minSimilarity: 0,
    minShareOfBest: 0,
    calls,
    async generate(batch: string[]) {
      calls.push(batch)
      return (steps.shift() ?? ((all) => all.map(vectorOf)))(batch)
    },
  }
}
const failing = (message: string) => () => {
  throw new Error(message)
}
const correct = (batch: string[]) => batch.map(vectorOf)

function waits() {
  const times: number[] = []
  return { times, wait: async (ms: number) => void times.push(ms) }
}

describe('the vectors of the evaluation', () => {
  test('are computed in batches, once, and returned in the order of the phrases', async () => {
    const provider = simulated()
    const contents = texts(BATCH + 8)
    expect(await generateMissing([...contents, contents[0]!], provider, cache)).toBe(BATCH + 8)
    expect(provider.calls.map((batch) => batch.length)).toEqual([BATCH, 8])

    expect(await generateMissing(contents, provider, cache)).toBe(0)
    expect(provider.calls).toHaveLength(2)

    const reversed = contents.toReversed()
    expect(readVectors(reversed.map((text) => ({ text })), cache)).toEqual(reversed.map(vectorOf))
  })

  test('go on from the batch that failed', async () => {
    const down = failing('fetch failed')
    const provider = simulated(correct, down, down, down)
    const { times, wait } = waits()
    const contents = texts(BATCH * 2 + 1)
    await expect(generateMissing(contents, provider, cache, { wait })).rejects.toThrow('fetch failed')
    expect(provider.calls).toHaveLength(4)
    expect(times).toEqual([20_000, 40_000])
    expect(cache.missing(contents)).toEqual(contents.slice(BATCH))
    expect(() => readVectors(contents.map((text) => ({ text })), cache)).toThrow(`${BATCH + 1} of ${BATCH * 2 + 1}`)

    const later = simulated()
    await generateMissing(contents, later, cache)
    expect(later.calls).toEqual([contents.slice(BATCH, BATCH * 2), contents.slice(BATCH * 2)])
    expect(cache.missing(contents)).toEqual([])
  })

  test('are asked for again after too many requests, but not with a wrong key', async () => {
    const { times, wait } = waits()
    const busy = simulated(failing('Voyage responded 429'))
    await generateMissing(texts(1), busy, cache, { wait })
    expect(busy.calls).toHaveLength(2)

    const wrongKey = simulated(failing('Voyage responded 401'))
    await expect(generateMissing(texts(2), wrongKey, cache, { wait })).rejects.toThrow('401')
    expect(wrongKey.calls).toHaveLength(1)
    expect(times).toHaveLength(1)
  })

  test.each<[string, (batch: string[]) => number[][], string]>([
    ['one is missing', (batch) => correct(batch).slice(1), '1 vectors instead of 2'],
    ['the size is wrong', (batch) => correct(batch).map((v) => v.slice(1)), 'without 1024 valid numbers'],
    ['it is not a number', (batch) => correct(batch).map((v) => v.with(5, NaN)), 'without 1024 valid numbers'],
    ['two are the same', (batch) => batch.map(() => vectorOf('phrase 0')), 'the same vector'],
  ])('are not saved or asked for again if %s', async (_, answer, message) => {
    const provider = simulated(answer)
    await expect(generateMissing(texts(2), provider, cache)).rejects.toThrow(message)
    expect(provider.calls).toHaveLength(1)
    expect(readdirSync(directory)).toEqual([])
  })

  test('are kept for each text and model, without the text, and a damaged file is computed again', async () => {
    await generateMissing(['made-up phrase 1'], simulated(), cache)
    expect(cache.missing(['made-up phrase 1', 'made-up phrase 2'])).toEqual(['made-up phrase 2'])
    expect(new VectorCache('another-model', directory).missing(['made-up phrase 1'])).toHaveLength(1)

    const [file, ...others] = readdirSync(directory)
    expect(others).toEqual([])
    const saved = readFileSync(join(directory, file!), 'utf8')
    expect(saved).not.toContain('phrase')
    expect(JSON.parse(saved)).toMatchObject({ model: MODEL, ...SETTINGS, preprocessing: PREPROCESSING })

    writeFileSync(join(directory, file!), saved.slice(0, 50))
    expect(cache.missing(['made-up phrase 1'])).toHaveLength(1)
  })

  test('come from the same request as when a memory is saved', async () => {
    const requests: { url: string; body: unknown }[] = []
    vi.stubGlobal('fetch', async (url: string, { body }: { body: string }) => {
      const sent = JSON.parse(body) as { input: string[] }
      requests.push({ url, body: sent })
      // Out of order: VoyageEmbeddings has to sort them.
      return Response.json({ data: sent.input.map((text, index) => ({ index, embedding: vectorOf(text) })).reverse() })
    })
    const contents = texts(3)
    await generateMissing(contents, new VoyageEmbeddings('made-up-key', MODEL, 0), cache)
    expect(requests).toEqual([
      { url: 'https://api.voyageai.com/v1/embeddings', body: { input: contents, model: 'voyage-4', ...SETTINGS } },
    ])
    expect(readVectors(contents.map((text) => ({ text })), cache)).toEqual(contents.map(vectorOf))
  })

  test('are computed again if what is indexed changes', () => {
    // If this fails, raise PREPROCESSING and change it here: the saved vectors no longer match.
    const all = indexableContent({ text: 'Lent it', person: 'Ann', place: 'Home', item: 'ladder' })
    expect([PREPROCESSING, all]).toEqual(['indexableContent-1', 'Lent it\nPerson: Ann\nPlace: Home\nItem: ladder'])
    expect(contentOf({ text: 'Lent it' })).toBe('Lent it')
  })
})

test('the estimate counts the prompt, by characters and by bytes', () => {
  // 38 characters of the prompt and 2 of the text, one of them with two bytes.
  expect(estimateTokens(['ñu'])).toEqual({ likely: 8, most: 41 })
  expect(estimateTokens([])).toEqual({ likely: 0, most: 0 })
})
