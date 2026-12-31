import { describe, expect, test } from 'vitest'
import { fuse } from '../src/application/search.ts'
import { readConfig } from '../src/config.ts'
import { highlight } from '../src/domain/highlight.ts'
import { createMemory } from '../src/domain/memory.ts'

const create = (text: string, details = {}) => createMemory('1', { userId: 'u', spaceId: 'u' }, { text, ...details }, new Date())
const highlighted = (query: string, text: string, details = {}) =>
  highlight(query, create(text, details)).map((r) => text.slice(r.start, r.end))

describe('highlight', () => {
  test('points at the person when asked who', () => {
    const text = 'I lent my ladder to Carlos on Sunday'
    expect(highlighted('Who did I lend my ladder to?', text, { person: 'carlos' })).toEqual(['Carlos'])
  })

  test('points at the place when asked where', () => {
    const text = 'I put the papers in the desk drawer'
    expect(highlighted('Where are the papers?', text, { place: 'desk drawer' })).toEqual(['desk drawer'])
  })

  test('understands Spanish, with or without accents', () => {
    const text = 'Guardé los papeles en el cajón'
    expect(highlighted('¿Dónde están los papeles?', text, { place: 'cajon' })).toEqual(['cajón'])
    expect(highlighted('a quien se lo di', 'Se lo di a Lucía', { person: 'Lucia' })).toEqual(['Lucía'])
  })

  test('infers nothing without the detail and never marks part of a word', () => {
    expect(highlighted('Who has it?', 'I lent it to Carlos')).toEqual([])
    expect(highlighted('Who came?', 'Annabel brought bread', { person: 'Ann' })).toEqual([])
    expect(highlighted('ladder', 'I lent it to Carlos', { person: 'Carlos' })).toEqual([])
  })

  test('keeps positions right after emoji', () => {
    expect(highlighted('Who came?', '🎉🎉 Lucy came', { person: 'Lucy' })).toEqual(['Lucy'])
  })
})

test('fuse puts what appears in both lists first, without duplicates', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((id) => ({ ...create(id), id }))
  expect(fuse([a!, b!], [c!, b!]).map((m) => m.id)).toEqual(['b', 'a', 'c'])
})

describe('configuration', () => {
  const minimal = { DATABASE_URL: 'postgresql://x', CODE_SECRET: 'x'.repeat(32) }

  test('rejects production with login codes in the console', () => {
    expect(() => readConfig({ ...minimal, APP_ENV: 'production' })).toThrow(/smtp/)
  })
  test('rejects Voyage without a key and a short secret', () => {
    expect(() => readConfig({ ...minimal, EMBEDDINGS: 'voyage', VOYAGE_API_KEY: '' })).toThrow(/VOYAGE_API_KEY/)
    expect(() => readConfig({ ...minimal, CODE_SECRET: 'short' })).toThrow(/CODE_SECRET/)
  })
  test('wants the photo endpoint without the bucket in it', () => {
    const photos = { PHOTOS_BUCKET: 'recuerda', PHOTOS_ACCESS_KEY_ID: 'id', PHOTOS_SECRET_ACCESS_KEY: 'secret' }
    const endpoint = 'https://account.r2.cloudflarestorage.com'
    expect(() => readConfig({ ...minimal, ...photos, PHOTOS_ENDPOINT: `${endpoint}/recuerda` })).toThrow(/PHOTOS_ENDPOINT/)
    expect(readConfig({ ...minimal, ...photos, PHOTOS_ENDPOINT: endpoint }).PHOTOS_BUCKET).toBe('recuerda')
  })
})
