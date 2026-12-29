/** Divides the phrases again with the seed. Run it after adding or renaming families. */
import { assignSplits, readSplit, splitNames, writeSplit } from './dataset.ts'

const examples = splitNames.flatMap((split) => readSplit(split))
const assigned = assignSplits(examples)
for (const split of splitNames) {
  const chosen = examples.filter(({ family }) => assigned.get(family) === split)
  writeSplit(split, chosen)
  console.log(`${split}: ${chosen.length}`)
}
