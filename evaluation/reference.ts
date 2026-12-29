/**
 * Exports what the rules answer, to compare any other implementation with them:
 * npx tsx evaluation/reference.ts
 * The phrases of the test split aren't here: they must stay unread.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { classify } from '../src/domain/intents/classify.ts'
import { contractCases, moreCases, type IntentCase } from '../tests/intent-cases.ts'
import { readSplit } from './dataset.ts'

export const REFERENCE = join(import.meta.dirname, 'reference', 'rules.jsonl')

/** One line for each case: id, text, language and the complete result of `classify`. */
export function referenceLines(): string {
  const numbered = (name: string, cases: IntentCase[]) =>
    cases.map(({ text, language }, index) => ({ id: `${name}-${String(index + 1).padStart(3, '0')}`, text, language }))
  const labelled = (['train', 'validation'] as const).flatMap((split) => readSplit(split).map(({ id, text, language }) => ({ id, text, language })))
  return [...labelled, ...numbered('contract', contractCases), ...numbered('more', moreCases)]
    .map((each) => `${JSON.stringify({ ...each, expected: classify(each.text, each.language) })}\n`)
    .join('')
}

if (process.argv[1] === import.meta.filename) {
  mkdirSync(dirname(REFERENCE), { recursive: true })
  const lines = referenceLines()
  writeFileSync(REFERENCE, lines)
  console.log(`${lines.split('\n').length - 1} cases in ${REFERENCE}`)
}
