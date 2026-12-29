/**
 * Compares three models on the vectors of Voyage with the labelled phrases. It never calls Voyage.
 *   npx tsx evaluation/compare.ts          chooses the parameters: by families within train, then validation
 *   npx tsx evaluation/compare.ts --test   the test, with the parameters written in `chosen`
 */
import { intents, languages, readSplit, type Example, type Intent, type Split } from './dataset.ts'
import { readVectors } from './embeddings.ts'

type Row = { example: Example; vector: number[] }
/** How likely each intent is, in the order of `intents`. They add up to 1. */
type Model = (vector: number[]) => number[]
type Train = (rows: Row[]) => Model

/** Chosen without the test: the best F1 across the families of train, then validation. The margin is the least difference between the two best answers. */
const chosen = {
  knn: { parameter: 15, margin: 0 },
  centroids: { parameter: 20, margin: 0 },
  logistic: { parameter: 0.001, margin: 0 },
}

const load = (split: Split): Row[] => {
  const examples = readSplit(split)
  return readVectors(examples).map((vector, index) => ({ example: examples[index]!, vector }))
}
const dot = (a: number[], b: number[]) => a.reduce((sum, value, index) => sum + value * b[index]!, 0)
const normalized = (vector: number[]) => vector.map((value) => value / Math.sqrt(dot(vector, vector)))
const softmax = (scores: number[]) => {
  const top = Math.max(...scores)
  const powers = scores.map((score) => Math.exp(score - top))
  const total = powers.reduce((a, b) => a + b, 0)
  return powers.map((power) => power / total)
}

const trainers: Record<keyof typeof chosen, { parameters: number[]; train: (parameter: number) => Train }> = {
  knn: {
    parameters: [1, 3, 5, 7, 9, 15],
    train: (k) => (rows) => (vector) => {
      const near = rows.map((r) => ({ intent: r.example.intent, near: dot(r.vector, vector) })).sort((a, b) => b.near - a.near).slice(0, k)
      const total = near.reduce((sum, r) => sum + r.near, 0)
      return intents.map((intent) => near.filter((r) => r.intent === intent).reduce((sum, r) => sum + r.near, 0) / total)
    },
  },
  centroids: {
    parameters: [5, 10, 20, 40],
    train: (sharpness) => (rows) => {
      const centers = intents.map((intent) => {
        const own = rows.filter((r) => r.example.intent === intent)
        return normalized(own[0]!.vector.map((_, index) => own.reduce((sum, r) => sum + r.vector[index]!, 0)))
      })
      return (vector) => softmax(centers.map((center) => sharpness * dot(center, vector)))
    },
  },
  logistic: {
    parameters: [0.0001, 0.001, 0.01, 0.1],
    train: (l2) => (rows) => {
      const size = rows[0]!.vector.length
      const weights = intents.map(() => new Array<number>(size + 1).fill(0))
      for (let step = 0; step < 1500; step++) {
        const slopes = weights.map((w) => w.map((value, index) => (index < size ? l2 * value : 0)))
        for (const { example, vector } of rows) {
          const guess = softmax(weights.map((w) => dot(vector, w) + w[size]!))
          intents.forEach((intent, c) => {
            const error = (guess[c]! - (example.intent === intent ? 1 : 0)) / rows.length
            const slope = slopes[c]!
            for (let index = 0; index < size; index++) slope[index]! += error * vector[index]!
            slope[size]! += error
          })
        }
        weights.forEach((w, c) => w.forEach((_, index) => (w[index]! -= 2 * slopes[c]![index]!)))
      }
      return (vector) => softmax(weights.map((w) => dot(vector, w) + w[size]!))
    },
  },
}

function answer(chances: number[], margin: number): Intent | null {
  const [best, second] = [...chances].sort((a, b) => b - a)
  return best! - second! < margin ? null : intents[chances.indexOf(best!)]!
}

function report(name: string, model: Model, rows: Row[], margin: number, detail = false) {
  const results = rows.map(({ example, vector }) => ({ example, answer: answer(model(vector), margin) }))
  const f1 = (some: typeof results) =>
    intents.reduce((sum, intent) => {
      const hits = some.filter((r) => r.example.intent === intent && r.answer === intent).length
      const both = some.filter((r) => r.example.intent === intent).length + some.filter((r) => r.answer === intent).length
      return sum + (both ? (2 * hits) / both : 0)
    }, 0) / intents.length
  const others = results.filter((r) => r.example.intent !== 'CREATE_CONTACT')
  console.log(
    `${name.padEnd(34)} right ${results.filter((r) => r.answer === r.example.intent).length}/${rows.length}` +
      `  F1 ${f1(results).toFixed(3)} (${languages.map((l) => `${l} ${f1(results.filter((r) => r.example.language === l)).toFixed(3)}`).join(', ')})` +
      `  abstains ${results.filter((r) => r.answer === null).length}` +
      `  false contacts ${others.filter((r) => r.answer === 'CREATE_CONTACT').length}/${others.length}`,
  )
  if (detail) for (const r of results) if (r.answer !== r.example.intent) console.log(`    ${r.example.id}: ${r.example.intent} -> ${r.answer}`)
}

/** Each family is guessed by a model that has not seen it, nor its translations. */
function acrossFamilies(rows: Row[], train: Train): Model {
  const families = [...new Set(rows.map((r) => r.example.family))]
  const answers = new Map<number[], number[]>()
  for (let fold = 0; fold < 6; fold++) {
    const out = new Set(families.filter((_, index) => index % 6 === fold))
    const model = train(rows.filter((r) => !out.has(r.example.family)))
    for (const r of rows) if (out.has(r.example.family)) answers.set(r.vector, model(r.vector))
  }
  return (vector) => answers.get(vector)!
}

const names = Object.keys(trainers) as (keyof typeof trainers)[]
const training = load('train')
if (process.argv[2] === '--test') {
  const test = load('test')
  for (const name of names) {
    const { parameter, margin } = chosen[name]
    const model = trainers[name].train(parameter)(training)
    report(`${name} ${parameter}, margin ${margin}`, model, test, margin, true)
    const start = performance.now()
    for (let round = 0; round < 50; round++) for (const { vector } of test) model(vector)
    console.log(`    ${((performance.now() - start) / 50 / test.length).toFixed(3)} ms for each phrase, once there is a vector`)
  }
} else {
  const validation = load('validation')
  for (const name of names) {
    for (const parameter of trainers[name].parameters) {
      const train = trainers[name].train(parameter)
      console.log(`\n${name} ${parameter}`)
      const [inside, model] = [acrossFamilies(training, train), train(training)]
      for (const margin of [0, 0.1, 0.2, 0.3]) {
        report(`  families of train, margin ${margin}`, inside, training, margin)
        report(`  validation, margin ${margin}`, model, validation, margin)
      }
    }
  }
}
