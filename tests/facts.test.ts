import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest'
import { PrismaFacts } from '../src/adapters/persistence/prisma-facts.ts'
import { PrismaMemories } from '../src/adapters/persistence/prisma-memories.ts'
import { PrismaSpaces } from '../src/adapters/persistence/prisma-spaces.ts'
import { connect, type PrismaClient } from '../src/adapters/persistence/prisma.ts'
import { Memories } from '../src/application/memories.ts'
import type { NewJob } from '../src/application/ports.ts'
import { Spaces } from '../src/application/spaces.ts'
import { contradictions, type Fact, type NewFact } from '../src/domain/fact.ts'
import { startApi, type Api } from './helpers.ts'

type Person = Awaited<ReturnType<Api['signIn']>>

let api: Api
let db: PrismaClient
let facts: PrismaFacts
beforeAll(async () => {
  api = await startApi()
  db = connect(inject('databaseUrl'))
  facts = new PrismaFacts(db)
})
afterAll(async () => {
  await api.close()
  await db.$disconnect()
})

const TEXT = { type: 'text', id: null } as const
const read = (kind: string, value: string, more: Partial<NewFact> = {}): NewFact => ({
  id: randomUUID(), kind, value, data: null, status: 'extracted', confidence: 0.9, extractor: 'test-1',
  source: { ...TEXT, page: null, quote: value }, ...more,
})
const save = async (person: Person, text: string, more: object = {}) => (await person.call('POST', '/memories', { text, ...more })).body
const open = async (person: Person, id: string) => (await person.call('GET', `/memories/${id}`)).body
const values = (memory: { facts?: Fact[] }) => (memory.facts ?? []).map(({ kind, value, status }) => `${kind} ${value} ${status}`)
const home = async (...people: [Person, string][]) => {
  const { id } = await db.space.create({ data: { id: randomUUID(), kind: 'household', name: 'Casa' } })
  await db.membership.createMany({ data: people.map(([{ user }, role]) => ({ spaceId: id, userId: user.id, role })) })
  return id
}

describe('what was read in a memory', () => {
  test('comes with where it was read, and is a proposal until someone confirms it', async () => {
    const ana = await api.signIn()
    const note = await save(ana, 'Compré la lavadora el 3 de enero')
    expect(note).not.toHaveProperty('facts')
    const [date, end] = [read('purchase_date', '2026-01-03'), read('warranty_until', '2028-01-03', { status: 'inferred', confidence: null })]
    expect(await facts.replaceRead(note.id, 1, TEXT, [date, end])).toBe(true)
    const shown = await open(ana, note.id)
    expect(shown.text).toBe('Compré la lavadora el 3 de enero')
    expect(shown.facts[0]).toMatchObject({ kind: 'purchase_date', status: 'extracted', source: { type: 'text', id: null, page: null, quote: '2026-01-03' } })
    expect(shown.facts[0].confidence).toBeCloseTo(0.9)
    expect(shown.facts[1]).toMatchObject({ status: 'inferred', confidence: null })

    const confirmed = await ana.call('POST', `/memories/${note.id}/facts/${date.id}/confirm`)
    expect(confirmed.status).toBe(200)
    expect(values(confirmed.body)).toEqual(['purchase_date 2026-01-03 confirmed', 'warranty_until 2028-01-03 inferred'])
    const right = await ana.call('POST', `/memories/${note.id}/facts/${end.id}/confirm`, { value: '2027-01-03' })
    expect(values(right.body)).toEqual(['purchase_date 2026-01-03 confirmed', 'warranty_until 2027-01-03 confirmed'])
    expect(right.body.text).toBe(note.text)
  })

  test('is replaced when it is read again, except what a person decided', async () => {
    const ana = await api.signIn()
    const note = await save(ana, 'x')
    const [right, wrong] = [read('store', 'Tienda Sol'), read('brand', 'Acme')]
    await facts.replaceRead(note.id, 1, TEXT, [right, wrong, read('model', 'A1')])
    await ana.call('POST', `/memories/${note.id}/facts/${right.id}/confirm`)
    expect(values((await ana.call('POST', `/memories/${note.id}/facts/${wrong.id}/reject`)).body)).toEqual(['model A1 extracted', 'store Tienda Sol confirmed'])
    // Twice, as if the work was done again.
    for (let i = 0; i < 2; i++) {
      await facts.replaceRead(note.id, 1, TEXT, [read('store', 'tienda sol'), read('brand', 'Acme'), read('model', 'B2')])
      expect(values(await open(ana, note.id))).toEqual(['model B2 extracted', 'store Tienda Sol confirmed'])
    }
    // Another source does not touch these.
    const photo = { type: 'photo', id: randomUUID() } as const
    await facts.replaceRead(note.id, 1, photo, [read('total', '10.00 BOB', { source: { ...photo, page: 1, quote: 'Total 10' } })])
    expect(values(await open(ana, note.id))).toHaveLength(3)
  })

  test('is forgotten when the words change, and what was read in the old ones never arrives', async () => {
    const ana = await api.signIn()
    const note = await save(ana, 'Costó 100')
    const [total, store] = [read('total', '100.00 BOB'), read('store', 'Sol')]
    await facts.replaceRead(note.id, 1, TEXT, [total, store])
    await ana.call('POST', `/memories/${note.id}/facts/${store.id}/confirm`)
    const edited = await ana.call('PATCH', `/memories/${note.id}`, { text: 'Costó 120', updatedAt: note.updatedAt })
    expect(edited.status).toBe(200)
    expect(values(await open(ana, note.id))).toEqual(['store Sol confirmed'])
    expect(values(edited.body)).toEqual(['store Sol confirmed'])
    expect(await facts.replaceRead(note.id, 1, TEXT, [read('total', '100.00 BOB')])).toBe(false)
    expect(await facts.replaceRead(note.id, 2, TEXT, [read('total', '120.00 BOB')])).toBe(true)
    expect(values(await open(ana, note.id))).toEqual(['store Sol confirmed', 'total 120.00 BOB extracted'])
    expect((await ana.call('POST', `/memories/${note.id}/facts/${total.id}/confirm`)).status).toBe(404)
  })

  test('says when two of them can not both be right', async () => {
    const ana = await api.signIn()
    const note = await save(ana, 'x')
    const [one, two] = [read('total', '100.00 BOB'), read('total', '120.00 BOB')]
    await facts.replaceRead(note.id, 1, TEXT, [one, two, read('product', 'mesa'), read('product', 'silla')])
    expect((await open(ana, note.id)).conflicts).toEqual(['total'])
    const { body } = await ana.call('POST', `/memories/${note.id}/facts/${two.id}/confirm`)
    expect(body).not.toHaveProperty('conflicts')
    expect((await ana.call('POST', `/memories/${note.id}/facts/${one.id}/confirm`)).body.conflicts).toEqual(['total'])
    const same = { ...one, status: 'extracted' } as Fact
    expect(contradictions([same, { ...same, value: '100.00 bob' }])).toEqual([])
  })

  test('is only seen and decided by who can see and edit the memory, and goes with it', async () => {
    const [ana, luis, eva, outsider] = [await api.signIn(), await api.signIn(), await api.signIn(), await api.signIn()]
    const spaceId = await home([ana, 'owner'], [luis, 'member'], [eva, 'viewer'])
    const note = await save(ana, 'x', { spaceId })
    const secret = await save(ana, 'x', { spaceId, audience: { visibility: 'private' } })
    const [open1, hidden] = [read('store', 'Sol'), read('store', 'Luna')]
    await facts.replaceRead(note.id, 1, TEXT, [open1])
    await facts.replaceRead(secret.id, 1, TEXT, [hidden])
    const decide = (person: Person, memory: string, fact: string) => person.call('POST', `/memories/${memory}/facts/${fact}/confirm`)
    expect((await decide(outsider, note.id, open1.id)).status).toBe(404)
    expect((await decide(eva, note.id, open1.id)).status).toBe(403)
    expect((await decide(luis, secret.id, hidden.id)).status).toBe(404)
    // The fact of another memory.
    expect((await decide(luis, note.id, hidden.id)).status).toBe(404)
    expect((await decide(luis, note.id, open1.id)).status).toBe(200)
    expect(await db.memoryFact.findUnique({ where: { id: open1.id } })).toMatchObject({ status: 'confirmed', resolvedBy: luis.user.id })
    expect((await luis.call('DELETE', '/me')).status).toBe(204)
    expect(values(await open(ana, note.id))).toEqual(['store Sol confirmed'])
    await ana.call('DELETE', `/memories/${note.id}`)
    expect(await db.memoryFact.count({ where: { memoryId: note.id } })).toBe(0)
  })
})

describe('the same message of a channel', () => {
  const setUp = () => {
    const spaces = new Spaces(new PrismaSpaces(db))
    return { spaces, memories: new Memories(new PrismaMemories(db, 'es', 'test'), spaces) }
  }
  const from = (id: string) => ({ text: 'Compré pan', source: { type: 'chat', id } })
  const job = (userId: string, key: string): NewJob => ({ kind: 'test.none', key, payload: {}, userId, runAt: new Date() })

  test('makes one memory, also when it arrives many times at once', async () => {
    const { spaces, memories } = setUp()
    const [ana, luis] = [await api.signIn(), await api.signIn()]
    const place = await spaces.enter(ana.user.id)
    const all = await Promise.all(Array.from({ length: 6 }, () => memories.create(place, from('m1'))))
    expect(all.filter(({ isNew }) => isNew)).toHaveLength(1)
    expect(new Set(all.map(({ memory }) => memory.id)).size).toBe(1)
    expect((await memories.create(place, from('m2'))).isNew).toBe(true)
    // Of someone else, it is another message.
    expect((await memories.create(await spaces.enter(luis.user.id), from('m1'))).isNew).toBe(true)
    // What the app saves has no message, and can say the same twice.
    for (let i = 0; i < 2; i++) expect((await memories.create(place, { text: 'Compré pan' })).isNew).toBe(true)
  })

  test('asks for its work once, and only if it was saved', async () => {
    const { spaces, memories } = setUp()
    const ana = await api.signIn()
    const place = await spaces.enter(ana.user.id)
    const [first, second] = [randomUUID(), randomUUID()]
    await memories.create(place, from('m1'), undefined, [job(ana.user.id, first)])
    await memories.create(place, from('m1'), undefined, [job(ana.user.id, second)])
    expect(await db.job.findMany({ where: { userId: ana.user.id }, select: { key: true } })).toEqual([{ key: first }])
    expect((await ana.call('DELETE', '/me')).status).toBe(204)
    expect(await db.job.count({ where: { key: first } })).toBe(0)
  })
})

describe('searching among some memories', () => {
  // The first way uses the meaning; the second, only words, as when the provider is down.
  test.each([['meaning', true], ['keywords', false]] as const)('combines space, details and dates by %s', async (mode, works) => {
    const other = await startApi({
      embeddings: {
        model: `filters-${mode}`, minSimilarity: 0.3, minShareOfBest: 0.8,
        generate: async (texts: string[]) => {
          if (!works) throw new Error('down')
          return texts.map((text) => Array.from({ length: 1024 }, (_, i) => (i === (/garant/i.test(text) ? 0 : 1) ? 1 : 0)))
        },
      },
    })
    const ana = await other.signIn()
    const spaceId = await home([ana, 'owner'])
    const text = 'garantía de la lavadora'
    const task = (dueAt: string) => ({ task: { dueAt } })
    const mine = await save(ana, text, { person: 'Carlos', language: 'es', ...task('2027-02-01T12:00:00Z') })
    const late = await save(ana, text, { person: 'Luisa', language: 'es', ...task('2027-06-01T12:00:00Z') })
    const mentioned = await save(ana, text, { place: 'Casa', language: 'es', mentionedDate: { at: '2027-02-10T12:00:00Z', hasTime: true } })
    const shared = await save(ana, text, { person: 'Carlos', language: 'es', spaceId })
    await save(ana, 'comprar pan', { person: 'Carlos', language: 'es' })
    await other.indexer.drain()
    const find = async (filter?: object, space?: string) => {
      const { status, body } = await ana.call('POST', '/search', { query: 'garantía', filter, ...(space && { spaceId: space }) })
      expect(status).toBe(200)
      expect(body.mode).toBe(mode)
      return body.results.map(({ memory }: { memory: { id: string } }) => memory.id).sort()
    }
    const ids = (...notes: { id: string }[]) => notes.map(({ id }) => id).sort()
    expect(await find()).toEqual(ids(mine, late, mentioned))
    expect(await find({})).toEqual(ids(mine, late, mentioned))
    expect(await find({ person: 'CARLOS' })).toEqual(ids(mine))
    expect(await find({ person: 'carlos' }, spaceId)).toEqual(ids(shared))
    expect(await find({ dateFrom: '2027-02-01T00:00:00Z', dateTo: '2027-03-01T00:00:00Z' })).toEqual(ids(mine, mentioned))
    expect(await find({ dateFrom: '2027-02-01T00:00:00Z', place: 'casa' })).toEqual(ids(mentioned))
    expect(await find({ status: 'pending' })).toEqual(ids(mine, late))
    // Nothing answers it: nothing is made up.
    expect(await find({ person: 'Nadie' })).toEqual([])
    await ana.call('DELETE', `/memories/${mine.id}`)
    expect(await find({ person: 'carlos' })).toEqual([])
    expect((await ana.call('POST', '/search', { query: 'x', filter: { dateFrom: '2027-03-01T00:00:00Z', dateTo: '2027-02-01T00:00:00Z' } })).status).toBe(400)
    await other.close()
  })
})
