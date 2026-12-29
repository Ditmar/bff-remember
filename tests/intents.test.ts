import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { readLists } from '../evaluation/lists.ts'
import { REFERENCE, referenceLines } from '../evaluation/reference.ts'
import { newMemory } from '../src/adapters/http/schemas.ts'
import { classify } from '../src/domain/intents/classify.ts'
import { contractCases, moreCases, type IntentCase } from './intent-cases.ts'

function check({ text, language, intent, reason, entities, phone }: IntentCase) {
  const result = classify(text, language)
  expect(result.intent).toBe(intent)
  if (reason) expect(result.reason).toBe(reason)
  if (entities) expect(result.entities.map((entity) => entity.text)).toEqual(entities)
  expect(result.phone).toBe(phone ?? null)
  for (const { text: words, start, end } of result.entities) expect(text.slice(start, end)).toBe(words)
}
const named = (cases: IntentCase[]) => cases.map((each) => [`${each.language}: ${each.text}`, each] as const)

describe('the rules of the contract', () => {
  test.each(named(contractCases))('%s', (_, each) => check(each))
})
describe('notes that the evaluation data does not have', () => {
  test.each(named(moreCases))('%s', (_, each) => check(each))
})

describe('the items of the lists written to measure them', () => {
  test.each((['tuning', 'second', 'held-out'] as const).flatMap((name) => readLists(name).map((each) => [each.id, each] as const)))('%s', (_, { text, language, items }) => {
    const { intent, entities } = classify(text, language)
    expect(intent === 'CREATE_CHECKLIST' ? entities.map((each) => each.text) : null).toEqual(items)
  })
})

describe('what the rules return', () => {
  test('tells the person from the phone, with the positions of JavaScript', () => {
    expect(classify('🎉 número de Charly 75732654', 'es').entities).toEqual([
      { type: 'person', text: 'Charly', start: 13, end: 19 },
      { type: 'phone', text: '75732654', start: 20, end: 28 },
    ])
  })
  test('is the same with accents in one or two characters', () => {
    const text = 'Teléfono de Damián Ríos: 75732654'
    const [person] = classify(text.normalize('NFD'), 'es').entities
    expect(person?.text.normalize('NFC')).toBe('Damián Ríos')
  })
  test('proposes up to 50 items of up to 120 characters', () => {
    const things = (count: number) => `Comprar ${Array.from({ length: count }, (_, index) => `cosa${'x'.repeat(index % 5)}`).join(', ')}`
    expect(classify(things(50), 'es').entities).toHaveLength(50)
    expect(classify(things(51), 'es')).toMatchObject({ intent: null, reason: 'unclear-list', entities: [] })
    expect(classify(`Comprar pan, ${'x'.repeat(121)}`, 'es')).toMatchObject({ intent: null, reason: 'unclear-list' })
  })
  test('is the reference that was exported', () => {
    const message = 'If the change is wanted: npx tsx evaluation/reference.ts'
    expect(referenceLines(), message).toBe(readFileSync(REFERENCE, 'utf8'))
  })
})

describe('the longest notes', () => {
  // Pieces that make a careless expression or loop go back again and again.
  const pieces = [
    'a', 'A', ' ', '\n', '.', ',', '-', '(', '¿', ': ', "a'", "ana's ", '7', '7 ', '1-', '75732654 ', '555-0143 ', '+1 ', 'Ana ', 'Ana de la ',
    'Ana y ', 'no ', 'número de ana ', 'llamar a ana o ', 'farmacia ', 'era ', 'siete ', 'setenta y ', 'double ', 'comprar ', 'comprar a, ',
    'tengo que ', 'pan y ', '- pan\n', 'a: ', 'water the ', '🎉', 'e\u0301', '\u0301', '\ud83c',
  ]
  const distinct = [(index: number) => `X${index.toString(26).replace(/\d/g, 'z')}q, `, (index: number) => `Ana ${7_000_000 + index}, `]
  const fill = (start: string, piece: (index: number) => string) => {
    let text = start
    for (let index = 0; text.length < 4000; index++) text += piece(index)
    return text.slice(0, 4000)
  }

  test('take a short time, whatever they say', () => {
    let slowest = 0
    for (const language of ['es', 'en']) {
      for (const start of ['', 'comprar ', 'Llamar a Ana al 75732654 ']) {
        for (const piece of [...pieces.map((each) => () => each), ...distinct]) {
          const text = fill(start, piece)
          const began = performance.now()
          classify(text, language)
          slowest = Math.max(slowest, performance.now() - began)
        }
      }
    }
    // Usually under 10 ms. The margin is for a busy computer: going back would take seconds.
    expect(slowest).toBeLessThan(250)
  })
  test('are read to the end', () => {
    const text = `${'Hoy fue un buen día. '.repeat(188)}El celular de Ana es 75732654`
    expect(newMemory.safeParse({ text }).success).toBe(true)
    expect(classify(text, 'es')).toMatchObject({ intent: 'CREATE_CONTACT', phone: '75732654' })
  })
})
