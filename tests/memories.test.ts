import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { plusMinutes, startApi, type Api } from './helpers.ts'

let api: Api
beforeAll(async () => {
  api = await startApi()
})
afterAll(() => api.close())

describe('save', () => {
  test('keeps the original words', async () => {
    const ana = await api.signIn()
    const text = 'I lent my ladder to Carlos on Sunday'
    const created = await ana.call('POST', '/memories', { text: `  ${text} `, person: 'Carlos', place: '' })
    expect(created.status).toBe(201)
    expect(created.body).toMatchObject({ text, person: 'Carlos', place: null, task: null })
    expect((await ana.call('GET', `/memories/${created.body.id}`)).body).toMatchObject({ text, person: 'Carlos' })
  })

  test('retrying with the same id does not duplicate, even in parallel', async () => {
    const ana = await api.signIn()
    const body = { id: randomUUID().toUpperCase(), text: 'I put the keys away' }
    const sent = await Promise.all([1, 2, 3].map(() => ana.call('POST', '/memories', body)))
    expect(sent.map((s) => s.status).sort()).toEqual([200, 200, 201])
    expect((await ana.call('GET', '/memories')).body.total).toBe(1)
  })

  test('explains which field is wrong', async () => {
    const ana = await api.signIn()
    const empty = await ana.call('POST', '/memories', { text: '   ' })
    expect(empty.status).toBe(400)
    expect(empty.body.error.fields).toEqual({ text: 'Write what you want to remember.' })
    const past = await ana.call('POST', '/memories', {
      text: 'Appointment',
      task: { dueAt: plusMinutes(api.clock.now, -1).toISOString() },
    })
    expect(past.status).toBe(422)
    expect(past.body.error.code).toBe('past_date')
    const far = await ana.call('POST', '/memories', { text: 'x', task: { dueAt: '9999-12-31T23:59:59-23:59' } })
    expect(far.status).toBe(400)
  })

  test('accepts text with NUL characters, without them', async () => {
    const ana = await api.signIn()
    const { status, body } = await ana.call('POST', '/memories', { text: 'Key\0s', person: '\0' })
    expect(status).toBe(201)
    expect(body).toMatchObject({ text: 'Keys', person: null })
    expect((await ana.call('POST', '/search', { query: 'ke\0ys' })).status).toBe(200)
  })
})

test("nobody can see, change, find or delete another person's memories", async () => {
  const [ana, luis] = [await api.signIn(), await api.signIn()]
  const { body } = await ana.call('POST', '/memories', { text: 'A secret of Ana', task: { dueAt: null } })
  const url = `/memories/${body.id}`
  expect((await luis.call('GET', url)).status).toBe(404)
  expect((await luis.call('PATCH', url, { text: 'x', updatedAt: body.updatedAt })).status).toBe(404)
  expect((await luis.call('DELETE', url)).status).toBe(404)
  expect((await luis.call('POST', `${url}/complete`)).status).toBe(404)
  expect((await luis.call('GET', '/memories')).body.total).toBe(0)
  expect((await luis.call('POST', '/search', { query: 'secret' })).body.results).toEqual([])
  expect((await luis.call('POST', '/memories', { id: body.id, text: 'x' })).status).toBe(409)
  expect((await api.call('GET', url)).status).toBe(401)
  expect((await ana.call('GET', url)).body.text).toBe('A secret of Ana')
})

describe('edit', () => {
  test('changes only what was sent, and details can be removed', async () => {
    const ana = await api.signIn()
    const { body } = await ana.call('POST', '/memories', { text: 'Keys', person: 'Luis', place: 'Box' })
    const edited = await ana.call('PATCH', `/memories/${body.id}`, { person: null, updatedAt: body.updatedAt })
    expect(edited.body).toMatchObject({ text: 'Keys', person: null, place: 'Box' })
    expect((await ana.call('PATCH', `/memories/${body.id}`, { updatedAt: edited.body.updatedAt })).status).toBe(400)
  })

  test('never overwrites a change made on another device', async () => {
    const ana = await api.signIn()
    const start = api.clock.now
    const { body } = await ana.call('POST', '/memories', { text: 'Original' })
    const url = `/memories/${body.id}`
    api.clock.now = plusMinutes(start, 1)
    await ana.call('PATCH', url, { text: 'From the phone', updatedAt: body.updatedAt })
    const tablet = await ana.call('PATCH', url, { text: 'From the tablet', updatedAt: body.updatedAt })
    expect(tablet.status).toBe(409)
    expect((await ana.call('GET', url)).body.text).toBe('From the phone')
    api.clock.now = start
  })

  test('an overdue to-do can be edited without touching its date', async () => {
    const ana = await api.signIn()
    const start = api.clock.now
    const dueAt = plusMinutes(start, 5).toISOString()
    const { body } = await ana.call('POST', '/memories', { text: 'Return book', task: { dueAt } })
    api.clock.now = plusMinutes(start, 10)
    const url = `/memories/${body.id}`
    const edit = { text: 'Return the book', task: { dueAt }, updatedAt: body.updatedAt }
    const edited = await ana.call('PATCH', url, edit)
    expect(edited.status).toBe(200)
    const otherPast = { updatedAt: edited.body.updatedAt, task: { dueAt: plusMinutes(start, 6).toISOString() } }
    expect((await ana.call('PATCH', url, otherPast)).status).toBe(422)
    api.clock.now = start
  })
})

test('to-dos are completed, leave the list, and can be reopened', async () => {
  const ana = await api.signIn()
  const { body } = await ana.call('POST', '/memories', { text: 'Pick up suit', task: { dueAt: null } })
  const url = `/memories/${body.id}`
  const pending = async () => (await ana.call('GET', '/memories?status=pending')).body.total
  expect(await pending()).toBe(1)
  expect((await ana.call('POST', `${url}/complete`)).body.task.completedAt).not.toBeNull()
  expect(await pending()).toBe(0)
  expect((await ana.call('POST', `${url}/reopen`)).body.task.completedAt).toBeNull()
  expect(await pending()).toBe(1)
  const note = await ana.call('POST', '/memories', { text: 'Note' })
  expect((await ana.call('POST', `/memories/${note.body.id}/complete`)).status).toBe(409)
})

describe('pages', () => {
  async function readAll(ana: Awaited<ReturnType<Api['signIn']>>, status: string) {
    const texts: string[] = []
    let cursor: string | null = null
    do {
      const url: string = `/memories?status=${status}&limit=2${cursor ? `&cursor=${cursor}` : ''}`
      const { body } = await ana.call('GET', url)
      texts.push(...body.items.map((m: { text: string }) => m.text))
      cursor = body.next
    } while (cursor)
    return texts
  }

  test('nothing is repeated or lost, even when created at the same instant', async () => {
    const ana = await api.signIn()
    for (let i = 0; i < 5; i++) await ana.call('POST', '/memories', { text: `n${i}` })
    expect((await readAll(ana, 'all')).sort()).toEqual(['n0', 'n1', 'n2', 'n3', 'n4'])
  })

  test('to-dos are sorted by date, with undated ones last', async () => {
    const ana = await api.signIn()
    const create = (text: string, minutes: number | null) =>
      ana.call('POST', '/memories', {
        text,
        task: { dueAt: minutes === null ? null : plusMinutes(api.clock.now, minutes).toISOString() },
      })
    await create('undated1', null)
    await create('late', 90)
    await create('undated2', null)
    await create('soon', 10)
    await create('middle', 50)
    const order = await readAll(ana, 'pending')
    expect(order.slice(0, 3)).toEqual(['soon', 'middle', 'late'])
    expect(order.slice(3).sort()).toEqual(['undated1', 'undated2'])
  })

  test('rejects a made-up cursor', async () => {
    const ana = await api.signIn()
    expect((await ana.call('GET', '/memories?cursor=made-up')).status).toBe(400)
    const oddYear = Buffer.from(`-000100-01-01T00:00:00.000Z|${randomUUID()}`).toString('base64url')
    expect((await ana.call('GET', `/memories?cursor=${oddYear}`)).status).toBe(400)
  })
})

describe('filters', () => {
  const texts = (body: { items: { text: string }[] }) => body.items.map((m) => m.text)

  test('by date: the to-dos of a day, done or not, sorted by time', async () => {
    const ana = await api.signIn()
    const at = (minutes: number) => plusMinutes(api.clock.now, minutes).toISOString()
    const save = (text: string, dueAt: string | null) => ana.call('POST', '/memories', { text, task: { dueAt } })
    await save('dentist', at(26 * 60))
    await save('call Ana', at(25 * 60))
    const done = await save('pay the bill', at(30 * 60))
    await ana.call('POST', `/memories/${done.body.id}/complete`)
    await save('next day', at(50 * 60))
    await save('no date', null)
    await ana.call('POST', '/memories', { text: 'note' })
    const day = `dueFrom=${encodeURIComponent(at(24 * 60))}&dueTo=${encodeURIComponent(at(48 * 60))}`

    const { body } = await ana.call('GET', `/memories?${day}`)
    expect(texts(body)).toEqual(['call Ana', 'dentist', 'pay the bill'])
    expect(body.total).toBe(3)
    expect(texts((await ana.call('GET', `/memories?${day}&status=pending`)).body)).toEqual(['call Ana', 'dentist'])
    expect(texts((await ana.call('GET', `/memories?${day}&limit=2`)).body)).toEqual(['call Ana', 'dentist'])
    const next = (await ana.call('GET', `/memories?${day}&limit=2`)).body.next
    expect(texts((await ana.call('GET', `/memories?${day}&limit=2&cursor=${next}`)).body)).toEqual(['pay the bill'])
  })

  test('by person, place or item, without minding capitals, and together', async () => {
    const ana = await api.signIn()
    await ana.call('POST', '/memories', { text: 'Lent the ladder', person: 'Carlos', item: 'Ladder' })
    await ana.call('POST', '/memories', { text: 'Lent a book', person: 'Carlos Pérez', item: 'Book' })
    await ana.call('POST', '/memories', { text: 'Keys in the drawer', place: 'Kitchen', item: 'Keys' })
    const bea = await api.signIn()
    await bea.call('POST', '/memories', { text: 'Not mine', person: 'Carlos' })

    expect(texts((await ana.call('GET', '/memories?person=carlos')).body)).toEqual(['Lent the ladder'])
    expect(texts((await ana.call('GET', '/memories?place=KITCHEN')).body)).toEqual(['Keys in the drawer'])
    expect(texts((await ana.call('GET', `/memories?person=${encodeURIComponent('Carlos Pérez')}`)).body)).toEqual([
      'Lent a book',
    ])
    expect((await ana.call('GET', '/memories?person=Carlos&item=Book')).body.total).toBe(0)
    expect((await ana.call('GET', '/memories?person=Carlos&item=ladder')).body.total).toBe(1)
  })

  test('explains a range that ends before it starts, or a date without a time zone', async () => {
    const ana = await api.signIn()
    const from = plusMinutes(api.clock.now, 60).toISOString()
    const to = api.clock.now.toISOString()
    const backwards = await ana.call('GET', `/memories?dueFrom=${from}&dueTo=${to}`)
    expect(backwards.status).toBe(400)
    expect(backwards.body.error.fields).toEqual({ dueTo: 'It has to be after dueFrom.' })
    expect((await ana.call('GET', '/memories?dueFrom=2026-12-28')).status).toBe(400)
  })
})
