/**
 * Computes the vectors of the labelled phrases with Voyage. By default it only says what it would cost:
 *   npx tsx evaluation/embed.ts
 * To call Voyage, WHICH COSTS MONEY, with VOYAGE_API_KEY in .env:
 *   npx tsx --env-file=.env evaluation/embed.ts --spend
 * It never prints the phrases, so that running it doesn't reveal the test.
 */
import { VoyageEmbeddings } from '../src/adapters/embeddings/voyage.ts'
import { readSplit, splitNames } from './dataset.ts'
import { BATCH, contentOf, estimateTokens, generateMissing, MODEL, PRICE, readVectors, VectorCache } from './embeddings.ts'

const options = process.argv.slice(2)
const spend = options.includes('--spend')
if (options.some((option) => option !== '--spend')) fail('Usage: npx tsx evaluation/embed.ts [--spend]')

const phrases = splitNames.flatMap((split) => readSplit(split))
const contents = phrases.map(contentOf)
const cache = new VectorCache(MODEL)
const missing = cache.missing(contents)
const { likely, most } = estimateTokens(missing)
const usd = (tokens: number) => `$${((tokens / 1_000_000) * PRICE.usdPerMillionTokens).toFixed(6)}`

console.log(`Model: ${MODEL}, $${PRICE.usdPerMillionTokens} per million tokens
Phrases: ${phrases.length}, ${missing.length} without a vector
Requests: ${Math.ceil(missing.length / BATCH)}, plus retries
Tokens, estimated without Voyage's tokenizer: about ${likely}, at most ${most}
Cost, without the free tokens or retries: about ${usd(likely)}, at most ${usd(most)}`)

if (!spend) {
  console.log('\nNothing was sent. To call Voyage, add --spend.')
} else if (missing.length) {
  const key = process.env.VOYAGE_API_KEY
  if (!key) fail('\nVOYAGE_API_KEY is missing. Nothing was sent.')
  try {
    // The similarity is only used to search.
    await generateMissing(contents, new VoyageEmbeddings(key, MODEL, 0), cache, {
      onBatch: (done, total) => console.log(`Saved ${done} of ${total}`),
    })
  } catch (error) {
    fail(`\n${error instanceof Error ? error.message : error}\nWhat was saved is kept. Run it again to go on from there.`)
  }
}

if (spend) {
  const lengths = readVectors(phrases, cache).map((vector) => Math.hypot(...vector))
  console.log(`\n${lengths.length} vectors, of length ${Math.min(...lengths).toFixed(4)} to ${Math.max(...lengths).toFixed(4)}`)
}

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}
