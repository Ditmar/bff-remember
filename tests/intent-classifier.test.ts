import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { REFERENCE } from '../evaluation/reference.ts'
import { RuleClassifier } from '../src/adapters/intents/rules.ts'
import { Intents } from '../src/application/intents.ts'
import type { IntentClassifier } from '../src/application/ports.ts'
import { type Classification } from '../src/domain/intents/classify.ts'

/** The classifier of the server, with everything that it logs. */
function read(classifier: IntentClassifier = new RuleClassifier()) {
  const logs: unknown[][] = []
  const log = (...entry: unknown[]) => void logs.push(entry)
  return { intents: new Intents(classifier, { info: log, error: log }), logs }
}
const abstention = (reason: string) => ({ intent: null, reason, entities: [], phone: null })

describe('the rules, behind the port', () => {
  const { intents, logs } = read()

  test('answer the same as the reference', async () => {
    type Case = { id: string; text: string; language: string; expected: Classification }
    const cases = readFileSync(REFERENCE, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Case)
    expect(cases.length).toBeGreaterThan(300)
    for (const { id, text, language, expected } of cases) expect(await intents.read(text, language), id).toEqual(expected)
  })
  test.each([
    ['a contact and a list', 'Llamar a Ana al 75732654 y comprar leche, huevos y pan', 'several-intents'],
    ['two phones', 'Charly 75732654 o 76543210', 'several-phones'],
  ])('abstain in a tie: %s', async (_, text, reason) => {
    expect(await intents.read(text, 'es')).toEqual(abstention(reason))
  })
  test.each(['', '   ', '\n\t', '...'])('abstain without words: %j', async (text) => {
    expect(await intents.read(text, 'es')).toEqual(abstention('empty'))
  })
  test.each([null, '', 'pt', 'ES', 'es-BO', 'constructor'])('abstain in the language %j', async (language) => {
    expect(await intents.read('Número de Charly 75732654', language)).toEqual(abstention('language'))
  })
  test('read 4000 characters to the end', async () => {
    const end = 'El celular de Ana es 75732654'
    const text = 'Hoy fue un buen día. '.repeat(200).slice(0, 4000 - end.length - 2) + '. ' + end
    expect(text).toHaveLength(4000)
    expect(await intents.read(text, 'es')).toMatchObject({ intent: 'CREATE_CONTACT', phone: '75732654' })
  })
  test('log nothing', () => {
    expect(logs).toEqual([])
  })
})

describe('a classifier that fails', () => {
  const note = 'Número de Charly 75732654'
  const failing = (fail: () => Promise<Classification>): IntentClassifier => ({ version: 'broken-1', classify: fail })

  test.each([
    ['at once', failing(() => { throw new TypeError(note) }), 'TypeError'],
    ['later', failing(async () => { throw new RangeError(note, { cause: note }) }), 'RangeError'],
    ['with something that is not an error', failing(() => Promise.reject(note)), 'string'],
  ])('%s gives null, and only the type of the error is logged', async (_, classifier, error) => {
    const { intents, logs } = read(classifier)
    expect(await intents.read(note, 'es')).toBeNull()
    expect(logs).toEqual([[{ error, classifier: 'broken-1' }, 'Could not classify a note']])
  })
})
