import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { vector } from '@electric-sql/pglite-pgvector'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { plusMinutes, startApi, type Api } from './helpers.ts'

const START = new Date('2026-12-28T14:00:00.000Z')
/** The last millisecond of 29/12/2026 in La Paz. */
const END_OF_DAY = '2026-12-30T03:59:59.999Z'
const TEXT = 'Mañana tengo que comprar leche, huevos y dos kilos de azúcar'

const example = (name: string) => JSON.parse(readFileSync(new URL(`fixtures/checklists/${name}.json`, import.meta.url), 'utf8'))
const item = (text: string, completed = false, id: string = randomUUID()) => ({ id, text, completed })

let api: Api
/** What was sent to the provider of the vectors. */
const vectors = { calls: 0 }
beforeAll(async () => {
  api = await startApi({
    embeddings: {
      model: 'counted-lists',
      minSimilarity: 0,
      minShareOfBest: 0,
      generate: async (texts) => {
        vectors.calls += 1
        return texts.map(() => Array.from({ length: 1024 }, () => 0.03125))
      },
    },
  })
})
beforeEach(() => void (api.clock.now = START))
afterAll(() => api.close())

type Person = Awaited<ReturnType<Api['signIn']>>
const texts = (body: { checklist: { text: string }[] }) => body.checklist.map(({ text }) => text)

async function withList(...names: string[]) {
  const ana = await api.signIn()
  const checklist = names.map((name) => item(name))
  const { status, body } = await ana.call('POST', '/memories', { text: TEXT, language: 'es', checklist })
  expect(status).toBe(201)
  return { ana, body, url: `/memories/${body.id}`, checklist }
}
const mark = (who: Person, url: string, itemId: string, action = 'complete') => who.call('POST', `${url}/checklist/${itemId}/${action}`)

describe('the list of a memory', () => {
  test('is confirmed with an edit, as in the contract', async () => {
    const ana = await api.signIn()
    // The vector is computed meanwhile.
    const expected = { ...example('respuesta-lista-confirmada'), indexed: expect.any(Boolean) }
    await ana.call('POST', '/memories', { id: expected.id, text: TEXT, language: 'es', task: null })
    const request = example('peticion-confirmar-lista')
    api.clock.now = plusMinutes(START, 1)
    expect(await ana.call('PATCH', `/memories/${expected.id}`, request)).toEqual({ status: 200, body: expected })
    // The answer got lost: trying again is refused, and the app finds it already saved.
    expect((await ana.call('PATCH', `/memories/${expected.id}`, request)).status).toBe(409)
    expect((await ana.call('GET', `/memories/${expected.id}`)).body).toEqual(expected)
    await ana.call('DELETE', `/memories/${expected.id}`)
  })

  test('comes wherever the memory does, in the order of the person, and empty when there is none', async () => {
    const { ana, body } = await withList('milk', 'eggs', 'two kilos of sugar', 'bread')
    expect(texts(body)).toEqual(['milk', 'eggs', 'two kilos of sugar', 'bread'])
    expect((await ana.call('GET', '/memories')).body.items[0].checklist).toEqual(body.checklist)
    expect((await ana.call('POST', '/search', { query: 'leche' })).body.results[0].memory.checklist).toEqual(body.checklist)
    expect((await ana.call('POST', '/memories', { text: 'Note' })).body.checklist).toEqual([])
  })

  test('can be created with something already done', async () => {
    const ana = await api.signIn()
    const { body } = await ana.call('POST', '/memories', { text: 'x', checklist: [item(' milk\0 ', true), item('eggs')] })
    expect(body.checklist).toMatchObject([{ text: 'milk', completedAt: START.toISOString() }, { text: 'eggs', completedAt: null }])
  })

  test('is replaced whole: corrected, sorted, added and removed, and what was done keeps when', async () => {
    const { ana, body, url, checklist } = await withList('milk', 'eggs', 'sugar')
    const [milk, eggs, sugar] = checklist as [ReturnType<typeof item>, ReturnType<typeof item>, ReturnType<typeof item>]
    const { body: marked } = await mark(ana, url, milk.id)
    api.clock.now = plusMinutes(START, 5)
    const next = [item('bread'), { ...sugar, text: 'brown sugar', completed: true }, { ...milk, completed: true }]
    const edited = await ana.call('PATCH', url, { checklist: next, updatedAt: marked.updatedAt })
    expect(edited.body.checklist).toEqual([
      { id: next[0]!.id, text: 'bread', completedAt: null },
      { id: sugar.id, text: 'brown sugar', completedAt: api.clock.now.toISOString() },
      { id: milk.id, text: 'milk', completedAt: START.toISOString() },
    ])
    expect((await ana.call('GET', url)).body).toEqual(edited.body)
    expect((await mark(ana, url, eggs.id)).status).toBe(404)
    // With another change and without `checklist`, it stays.
    api.clock.now = plusMinutes(START, 6)
    const other = await ana.call('PATCH', url, { place: 'Market', updatedAt: edited.body.updatedAt })
    expect(other.body).toMatchObject({ place: 'Market', checklist: edited.body.checklist })
    const emptied = await ana.call('PATCH', url, { checklist: [], updatedAt: other.body.updatedAt })
    expect(emptied.body).toMatchObject({ text: body.text, checklist: [] })
    expect((await ana.call('GET', url)).body.checklist).toEqual([])
  })

  test('is not duplicated by trying again, even in parallel', async () => {
    const ana = await api.signIn()
    const body = { id: randomUUID(), text: TEXT, checklist: [item('milk'), item('eggs')] }
    const sent = await Promise.all([1, 2, 3].map(() => ana.call('POST', '/memories', body)))
    sent.push(await ana.call('POST', '/memories', body))
    expect(sent.map(({ status }) => status).sort()).toEqual([200, 200, 200, 201])
    for (const { body: answer } of sent) expect(texts(answer)).toEqual(['milk', 'eggs'])
    // A later try with another list gets the saved one.
    expect(texts((await ana.call('POST', '/memories', { ...body, checklist: [item('bread')] })).body)).toEqual(['milk', 'eggs'])
  })

  test('is refused whole when it changed on another device', async () => {
    const { ana, body, url, checklist } = await withList('milk', 'eggs')
    // Even within the same millisecond.
    await mark(ana, url, checklist[0]!.id)
    const late = await ana.call('PATCH', url, { text: 'Other', checklist: [item('bread')], updatedAt: body.updatedAt })
    expect([late.status, late.body.error.code]).toEqual([409, 'conflict'])
    const { body: now } = await ana.call('GET', url)
    expect(now).toMatchObject({ text: TEXT, checklist: [{ text: 'milk', completedAt: START.toISOString() }, { text: 'eggs' }] })
  })

  test('goes away with its memory', async () => {
    const { ana, url, checklist, body } = await withList('milk')
    expect((await ana.call('DELETE', url)).status).toBe(204)
    // The same identifiers can be used again: nothing was left behind.
    const again = await ana.call('POST', '/memories', { id: body.id, text: 'Again', checklist })
    expect([again.status, texts(again.body)]).toEqual([201, ['milk']])
  })

  test('has limits, and says what is wrong', async () => {
    const ana = await api.signIn()
    const send = (checklist: unknown) => ana.call('POST', '/memories', { text: 'x', checklist })
    const fifty = Array.from({ length: 50 }, (_, index) => item(`${index} ${'ñ'.repeat(117)}`.slice(0, 120)))
    const most = await ana.call('POST', '/memories', { text: 'ñ'.repeat(4000), checklist: fifty })
    expect(most.status).toBe(201)
    expect(texts(most.body)).toEqual(fifty.map(({ text }) => text))

    const repeated = item('milk')
    const upper = { ...repeated, id: repeated.id.toUpperCase() }
    for (const [checklist, field] of [
      [[...fifty, item('one more')], 'checklist'],
      [[repeated, upper], 'checklist'],
      [[item('a'.repeat(121))], 'checklist.0.text'],
      [[item('milk'), item('  ')], 'checklist.1.text'],
      [[{ ...item('milk'), id: 'x' }], 'checklist.0.id'],
      [[{ id: randomUUID(), text: 'milk' }], 'checklist.0.completed'],
      [[{ ...item('milk'), position: 1 }], 'checklist.0'],
      [null, 'checklist'],
    ] as const) {
      const { status, body } = await send(checklist)
      expect([status, Object.keys(body.error.fields)]).toEqual([400, [field]])
    }
    const url = `/memories/${most.body.id}`
    expect((await ana.call('PATCH', url, { checklist: [repeated, repeated], updatedAt: most.body.updatedAt })).status).toBe(400)
  })
})

describe('marking an item', () => {
  test('can be repeated, reopened, and does not touch the to-do', async () => {
    const ana = await api.signIn()
    const checklist = [item('milk'), item('eggs')]
    const { body: saved } = await ana.call('POST', '/memories', { text: TEXT, task: { dueAt: null }, checklist })
    const url = `/memories/${saved.id}`
    api.clock.now = plusMinutes(START, 1)
    const done = await mark(ana, url, checklist[0]!.id.toUpperCase())
    expect(done.status).toBe(200)
    expect(done.body.checklist).toMatchObject([{ completedAt: api.clock.now.toISOString() }, { completedAt: null }])
    expect(done.body.updatedAt).not.toBe(saved.updatedAt)
    api.clock.now = plusMinutes(START, 2)
    // The answer got lost and it is sent again: the same, also `updatedAt`.
    expect((await mark(ana, url, checklist[0]!.id)).body).toEqual(done.body)
    const all = await mark(ana, url, checklist[1]!.id)
    expect(all.body.task).toEqual({ dueAt: null, hasTime: false, completedAt: null })
    expect((await ana.call('GET', '/memories?status=pending')).body.total).toBe(1)
    const completed = await ana.call('POST', `${url}/complete`)
    expect(completed.body.checklist).toEqual(all.body.checklist)
    const reopened = await mark(ana, url, checklist[1]!.id, 'reopen')
    expect(reopened.body.checklist).toMatchObject([{ completedAt: plusMinutes(START, 1).toISOString() }, { completedAt: null }])
    expect(reopened.body.task.completedAt).not.toBeNull()
    // Without the to-do, the list stays.
    const { body } = await ana.call('PATCH', url, { task: null, updatedAt: reopened.body.updatedAt })
    expect(body).toMatchObject({ task: null, checklist: reopened.body.checklist })
  })

  test('works with several at once', async () => {
    const { ana, url, checklist } = await withList('1', '2', '3', '4', '5', '6')
    const sent = await Promise.all(checklist.map(({ id }) => mark(ana, url, id)))
    expect(sent.map(({ status }) => status)).toEqual(checklist.map(() => 200))
    const { body } = await ana.call('GET', url)
    expect(body.checklist.filter((each: { completedAt: string | null }) => each.completedAt === null)).toEqual([])
  })

  test('says so when it is not there', async () => {
    const { ana, url } = await withList('milk')
    const missing = await mark(ana, url, randomUUID())
    expect([missing.status, missing.body.error.code]).toEqual([404, 'not_found'])
    expect((await mark(ana, `/memories/${randomUUID()}`, randomUUID())).status).toBe(404)
    expect((await mark(ana, url, 'x')).status).toBe(400)
  })
})

test("nobody can see, mark or change another person's list, or learn that an item exists", async () => {
  const { ana, body, url, checklist } = await withList('milk')
  const luis = await api.signIn()
  const [milk] = checklist
  const denied = await mark(luis, url, milk!.id)
  expect(denied).toEqual(await mark(luis, `/memories/${randomUUID()}`, randomUUID()))
  expect(denied.status).toBe(404)
  expect((await luis.call('PATCH', url, { checklist: [], updatedAt: body.updatedAt })).status).toBe(404)
  expect((await luis.call('POST', '/memories', { id: body.id, text: 'x', checklist: [item('mine')] })).status).toBe(409)
  expect((await api.call('POST', `${url}/checklist/${milk!.id}/complete`)).status).toBe(401)
  // The same item id in a memory of his is another item.
  const his = await luis.call('POST', '/memories', { text: 'Mine', checklist: [{ ...milk!, text: 'his milk' }] })
  expect(his.status).toBe(201)
  expect((await mark(luis, `/memories/${his.body.id}`, milk!.id)).body.checklist[0].completedAt).not.toBeNull()
  expect((await ana.call('GET', url)).body).toEqual({ ...body, indexed: expect.any(Boolean) })
})

describe('a date without a time', () => {
  const day = { dueAt: END_OF_DAY, hasTime: false }

  test('is kept, is there on its day, and is not overdue before it ends', async () => {
    const ana = await api.signIn()
    const { status, body } = await ana.call('POST', '/memories', { text: 'Milk', task: day })
    expect([status, body.task]).toEqual([201, { ...day, completedAt: null }])
    const on = async (from: string, to: string) => (await ana.call('GET', `/memories?dueFrom=${from}&dueTo=${to}`)).body.total
    expect(await on('2026-12-29T04:00:00Z', '2026-12-30T04:00:00Z')).toBe(1)
    expect(await on('2026-12-28T04:00:00Z', '2026-12-29T04:00:00Z')).toBe(0)
    expect(await on('2026-12-30T04:00:00Z', '2026-12-31T04:00:00Z')).toBe(0)
    // Completing keeps it.
    expect((await ana.call('POST', `/memories/${body.id}/complete`)).body.task).toMatchObject(day)

    api.clock.now = new Date('2026-12-30T03:59:00.000Z')
    const luis = await api.signIn()
    expect((await luis.call('POST', '/memories', { text: 'Late', task: day })).status).toBe(201)
    api.clock.now = new Date('2026-12-30T04:00:00.000Z')
    expect((await luis.call('POST', '/memories', { text: 'Too late', task: day })).body.error.code).toBe('past_date')
  })

  test('means nothing without a date', async () => {
    const ana = await api.signIn()
    for (const task of [{ dueAt: null }, { dueAt: null, hasTime: true }, { dueAt: null, hasTime: false }]) {
      const { body } = await ana.call('POST', '/memories', { text: 'x', task })
      expect(body.task).toEqual({ dueAt: null, hasTime: false, completedAt: null })
      // A date added later by an older app has its time.
      const dueAt = plusMinutes(START, 60).toISOString()
      const { body: dated } = await ana.call('PATCH', `/memories/${body.id}`, { task: { dueAt }, updatedAt: body.updatedAt })
      expect(dated.task).toEqual({ dueAt, hasTime: true, completedAt: null })
    }
  })

  test('has one again when it is chosen', async () => {
    const ana = await api.signIn()
    const { body } = await ana.call('POST', '/memories', { text: 'x', task: day })
    const task = { dueAt: '2026-12-29T13:00:00.000Z', hasTime: true }
    expect((await ana.call('PATCH', `/memories/${body.id}`, { task, updatedAt: body.updatedAt })).body.task).toMatchObject(task)
  })
})

describe('an app from before', () => {
  test('saves as always, and what it does not send has a time and no list', async () => {
    const ana = await api.signIn()
    const dueAt = plusMinutes(START, 60).toISOString()
    const { status, body } = await ana.call('POST', '/memories', { text: 'Dentist', task: { dueAt } })
    expect(status).toBe(201)
    expect(body).toMatchObject({ task: { dueAt, hasTime: true, completedAt: null }, checklist: [] })
  })

  test('does not spoil what it does not know when it edits', async () => {
    const ana = await api.signIn()
    const saved = await ana.call('POST', '/memories', { text: 'Milk', task: { dueAt: END_OF_DAY, hasTime: false }, checklist: [item('milk')] })
    const url = `/memories/${saved.body.id}`
    const same = await ana.call('PATCH', url, { text: 'Oat milk', task: { dueAt: END_OF_DAY }, updatedAt: saved.body.updatedAt })
    expect(same.body).toMatchObject({ text: 'Oat milk', task: { dueAt: END_OF_DAY, hasTime: false }, checklist: saved.body.checklist })
    const dueAt = plusMinutes(START, 90).toISOString()
    const moved = await ana.call('PATCH', url, { task: { dueAt }, updatedAt: same.body.updatedAt })
    expect(moved.body).toMatchObject({ task: { dueAt, hasTime: true }, checklist: saved.body.checklist })
  })
})

test('marking or editing items, or the time of a date, computes no vector', async () => {
  const { ana, url, checklist } = await withList('milk', 'eggs')
  await api.indexer.drain()
  const before = vectors.calls
  expect(before).toBeGreaterThan(0)
  const steps = [
    () => mark(ana, url, checklist[0]!.id),
    () => mark(ana, url, checklist[0]!.id, 'reopen'),
    async () => ana.call('PATCH', url, { checklist: [item('bread'), checklist[1]], updatedAt: (await ana.call('GET', url)).body.updatedAt }),
    async () => ana.call('PATCH', url, { task: { dueAt: END_OF_DAY, hasTime: false }, updatedAt: (await ana.call('GET', url)).body.updatedAt }),
  ]
  for (const step of steps) {
    api.clock.now = plusMinutes(api.clock.now, 1)
    const { status, body } = await step()
    expect([status, body.indexed]).toEqual([200, true])
    await api.indexer.drain()
  }
  expect(vectors.calls).toBe(before)
  // Another text with another list does, once.
  const { body } = await ana.call('GET', url)
  const edited = await ana.call('PATCH', url, { text: 'Pan', checklist: [item('bread')], updatedAt: body.updatedAt })
  expect(edited.body).toMatchObject({ text: 'Pan', indexed: false })
  await api.indexer.drain()
  expect(vectors.calls).toBe(before + 1)
  expect((await ana.call('GET', url)).body).toMatchObject({ indexed: true, checklist: [{ text: 'bread' }] })
})

test('the new migrations keep the date and the time of the memories from before', async () => {
  const db = await PGlite.create({ extensions: { vector } })
  const migrations = new URL('../prisma/migrations/', import.meta.url)
  const names = readdirSync(migrations).filter((name) => /^\d/.test(name)).sort()
  const run = (name: string) => db.exec(readFileSync(new URL(`${name}/migration.sql`, migrations), 'utf8'))
  const isNew = (name: string) => name >= '20261228000000'
  for (const name of names.filter((name) => !isNew(name))) await run(name)
  const [user, dated, undated] = [randomUUID(), randomUUID(), randomUUID()]
  const dueAt = '2026-12-29T18:30:00.000Z'
  await db.query(`INSERT INTO users (id, email) VALUES ($1, 'ana@example.com')`, [user])
  const insert = `INSERT INTO memories (id, user_id, text, is_task, due_at, created_at, updated_at, next_index_at)
    VALUES ($1, $2, 'Dentist', true, $3, $4, $4, $4)`
  for (const [id, due] of [[dated, dueAt], [undated, null]]) await db.query(insert, [id, user, due, START.toISOString()])
  const before = await db.query<object>('SELECT * FROM memories ORDER BY id')

  for (const name of names.filter(isNew)) await run(name)
  const after = await db.query<{ id: string; due_at: Date | null }>('SELECT * FROM memories ORDER BY id')
  // Later migrations can add more columns.
  expect(after.rows).toMatchObject(before.rows.map((row) => ({ ...row, due_has_time: true, mentioned_at: null, mentioned_has_time: true })))
  expect(after.rows.find(({ id }) => id === dated)?.due_at?.toISOString()).toBe(dueAt)
  // A server from before can still save.
  await db.query(insert, [randomUUID(), user, dueAt, START.toISOString()])
  await db.close()
})
