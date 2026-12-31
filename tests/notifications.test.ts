import { randomUUID } from 'node:crypto'
import { afterEach, afterAll, beforeAll, beforeEach, describe, expect, inject, test, vi } from 'vitest'
import { isVisible, seenByMember } from '../src/adapters/persistence/access.ts'
import { connect, type PrismaClient } from '../src/adapters/persistence/prisma.ts'
import { ExpoPush } from '../src/adapters/push/expo.ts'
import type { PushMessage, PushResult } from '../src/application/ports.ts'
import { alertTime, wordsFor } from '../src/domain/notification.ts'
import { dayIn, dayOfEnd, instantAt, isTimeZone } from '../src/domain/zones.ts'
import { startApi, type Api } from './helpers.ts'

type Person = Awaited<ReturnType<Api['signIn']>>

/** 8:00 in La Paz. */
const START = new Date('2026-12-30T12:00:00.000Z')
const NINE = new Date('2026-12-30T13:00:00.000Z')
const THREE = '2026-12-30T19:00:00.000Z'
const END_OF_DAY = '2026-12-31T03:59:59.999Z'
const LA_PAZ = 'America/La_Paz'

const push = {
  sent: [] as PushMessage[],
  answer: ((message) => ({ ticket: `t-${message.token}-${message.id}` })) as (message: PushMessage) => PushResult,
  removed: [] as string[],
  async send(messages: PushMessage[]) {
    push.sent.push(...messages)
    return messages.map((message) => push.answer(message))
  },
  gone: async (tickets: string[]) => tickets.filter((ticket) => push.removed.some((token) => ticket.includes(token))),
}
let api: Api
let db: PrismaClient
beforeAll(async () => {
  api = await startApi({ push }, { FLAG_SERVER_NOTIFICATIONS: 'on', FLAG_SERIES: 'on' })
  db = connect(inject('databaseUrl'))
})
beforeEach(async () => {
  api.clock.now = START
  push.sent = []
  push.removed = []
  push.answer = (message) => ({ ticket: `t-${message.token}-${message.id}` })
  await db.memory.deleteMany()
  await db.job.deleteMany()
})
afterEach(() => vi.unstubAllGlobals())
afterAll(async () => {
  await api.close()
  await db.$disconnect()
})

const token = (name: string) => `ExponentPushToken[${name}]`
const register = async (person: Person, name: string, more: object = {}) =>
  expect((await person.call('PUT', '/devices/current', { token: token(name), platform: 'ios', timeZone: LA_PAZ, language: 'es', ...more })).status).toBe(204)
const at = async (when: Date | string) => {
  api.clock.now = new Date(when)
  await api.notifier.drain()
  await api.jobs.drain()
}
const reached = () => push.sent.map((message) => /\[(.+)\]/.exec(message.token)![1]).sort()
async function home(kind: 'household' | 'organization', ...people: [Person, string][]) {
  const { id } = await db.space.create({ data: { id: randomUUID(), kind, name: 'x' } })
  await db.membership.createMany({ data: people.map(([{ user }, role]) => ({ spaceId: id, userId: user.id, role })) })
  return id
}
const save = async (person: Person, spaceId: string | undefined, task: object, more: object = {}) => {
  const { status, body } = await person.call('POST', '/memories', { text: 'Pagar la luz secreta', spaceId, task, ...more })
  expect(status).toBe(201)
  return body
}
/** Two people in a household, each with a phone of a unique name. */
async function couple() {
  const [ana, luis] = [await api.signIn(), await api.signIn()]
  const id = randomUUID().slice(0, 6)
  await register(ana, `ana-${id}`)
  await register(luis, `luis-${id}`)
  return { ana, luis, a: `ana-${id}`, l: `luis-${id}`, spaceId: await home('household', [ana, 'owner'], [luis, 'member']) }
}

describe('what is due in a household', () => {
  test('a series warns each day, even if one of them was missed', async () => {
    const { ana, a, l, spaceId } = await couple()
    await save(ana, spaceId, { dueAt: THREE, repeat: { days: ['wednesday', 'thursday', 'saturday'], until: '2027-01-02', timeZone: LA_PAZ } })
    const days: (string | undefined)[][] = []
    for (const day of ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-06']) {
      push.sent = []
      await at(`${day}T19:00:00.000Z`)
      await at(`${day}T19:01:00.000Z`)
      days.push(reached())
    }
    expect(days).toEqual([[a, l], [a, l], [], [a, l], []])
  })

  test('reaches everyone at its time, once, without its words', async () => {
    const { ana, a, l, spaceId } = await couple()
    const note = await save(ana, spaceId, { dueAt: THREE })
    await at('2026-12-30T18:59:00.000Z')
    expect(push.sent).toEqual([])
    for (const minute of ['00', '01', '30']) await at(`2026-12-30T19:${minute}:00.000Z`)
    expect(reached()).toEqual([a, l])
    expect(push.sent[0]).toMatchObject({ title: 'Recordatorio', body: 'Tienes algo pendiente en un espacio compartido.', data: { memoryId: note.id } })
    expect(JSON.stringify([push.sent, await db.notification.findMany(), await db.job.findMany()])).not.toContain('luz')
  })

  test('says what it is only on the phones that asked for it, each in its language', async () => {
    const { ana, luis, a, l, spaceId } = await couple()
    await register(ana, a, { showsContent: true })
    await register(luis, l, { language: 'en' })
    await save(ana, spaceId, { dueAt: THREE })
    await at(THREE)
    const said = Object.fromEntries(push.sent.map((message) => [message.token, message.body]))
    expect(said).toEqual({ [token(a)]: 'Pagar la luz secreta', [token(l)]: 'There is something to do in a shared space.' })
  })

  test('without a time, at nine in the morning of each one', async () => {
    const { ana, luis, a, l, spaceId } = await couple()
    await register(luis, l, { timeZone: 'Europe/Madrid' })
    await save(ana, spaceId, { dueAt: END_OF_DAY, hasTime: false })
    // Nine in Madrid is four in the morning in La Paz.
    await at('2026-12-30T07:59:00.000Z')
    expect(push.sent).toEqual([])
    await at('2026-12-30T08:00:00.000Z')
    expect(reached()).toEqual([l])
    await at(NINE)
    expect(reached()).toEqual([a, l])
  })

  test('is not announced if it was done, deleted, moved or made private before', async () => {
    const { ana, luis, l, spaceId } = await couple()
    const [done, deleted, moved, hidden] = [await save(ana, spaceId, { dueAt: THREE }), await save(ana, spaceId, { dueAt: THREE }), await save(ana, spaceId, { dueAt: THREE }), await save(ana, spaceId, { dueAt: THREE })]
    await luis.call('POST', `/memories/${done.id}/complete`)
    await ana.call('DELETE', `/memories/${deleted.id}`)
    await ana.call('PATCH', `/memories/${moved.id}`, { task: { dueAt: '2026-12-30T21:00:00.000Z' }, updatedAt: moved.updatedAt })
    await ana.call('PATCH', `/memories/${hidden.id}`, { audience: { visibility: 'private' }, updatedAt: hidden.updatedAt })
    await at(THREE)
    // The private one, only to who wrote it.
    expect(push.sent.map(({ data }) => data.memoryId)).toEqual([hidden.id])
    await at('2026-12-30T21:00:00.000Z')
    expect(push.sent.filter(({ data }) => data.memoryId === moved.id)).toHaveLength(2)
    expect(reached().filter((name) => name === l)).toHaveLength(1)
  })

  test('is checked again just before sending it', async () => {
    const { ana, luis, a, spaceId } = await couple()
    await save(ana, spaceId, { dueAt: THREE })
    // It fails, and before it is tried again Luis leaves.
    push.answer = () => ({ problem: 'later' })
    await at(THREE)
    push.sent = []
    push.answer = ({ token }) => ({ ticket: token })
    await db.membership.delete({ where: { spaceId_userId: { spaceId, userId: luis.user.id } } })
    await at('2026-12-30T19:05:00.000Z')
    expect(reached()).toEqual([a])
  })

  test('does not arrive late, nor for what was already past', async () => {
    const { ana, spaceId } = await couple()
    const old = await save(ana, spaceId, { dueAt: THREE })
    await db.memory.update({ where: { id: old.id }, data: { dueAt: new Date('2026-12-30T09:00:00.000Z') } })
    await save(ana, spaceId, { dueAt: THREE })
    await at(START)
    await at('2026-12-30T21:00:00.000Z')
    expect(push.sent).toEqual([])
  })
})

describe('the phones', () => {
  test('all of a person are warned, except the one that signed out', async () => {
    const { ana, a, spaceId } = await couple()
    const [second, third] = [await api.signIn(ana.email), await api.signIn(ana.email)]
    await register(second, `${a}-2`)
    await register(third, `${a}-3`)
    expect((await third.call('DELETE', '/auth/sessions/current')).status).toBe(204)
    await save(ana, spaceId, { dueAt: THREE }, { audience: { visibility: 'private' } })
    await at(THREE)
    expect(reached()).toEqual([a, `${a}-2`])
  })

  test('one that changes hands is only of the last one, and one can be turned off', async () => {
    const { ana, luis, a, l, spaceId } = await couple()
    // Luis signs in on the phone of Ana, that never signed out.
    await register(luis, a)
    await save(ana, spaceId, { dueAt: THREE })
    await at(THREE)
    expect(push.sent.map((message) => [message.token, message.data.owner])).toEqual([[token(a), luis.user.id]])
    api.clock.now = START
    expect((await luis.call('DELETE', '/devices/current')).status).toBe(204)
    expect(await db.device.count({ where: { pushToken: { in: [token(a), token(l)] } } })).toBe(0)
  })

  test('after a failure, only those that did not get it are tried again', async () => {
    const { ana, a, spaceId } = await couple()
    const second = await api.signIn(ana.email)
    await register(second, `${a}-2`)
    await save(ana, spaceId, { dueAt: THREE }, { audience: { visibility: 'private' } })
    push.answer = ({ token: to }) => (to === token(a) ? { ticket: 'ok' } : { problem: 'later' })
    await at(THREE)
    push.sent = []
    push.answer = () => ({ ticket: 'ok-2' })
    await at('2026-12-30T19:05:00.000Z')
    await at('2026-12-30T19:30:00.000Z')
    expect(reached()).toEqual([`${a}-2`])
  })

  test('one without the app is forgotten, at once or when the service says so', async () => {
    const { ana, a, l, spaceId } = await couple()
    await save(ana, spaceId, { dueAt: THREE })
    push.answer = ({ token: to }) => (to === token(a) ? { problem: 'gone' } : { ticket: to })
    push.removed = [l]
    await at(THREE)
    expect(await db.device.findMany({ where: { pushToken: { in: [token(a), token(l)] } }, select: { pushToken: true } })).toEqual([{ pushToken: token(l) }])
    await at('2026-12-30T19:21:00.000Z')
    expect(await db.device.count({ where: { pushToken: token(l) } })).toBe(0)
  })

  test('only with a token, a zone and a language that are valid', async () => {
    const ana = await api.signIn()
    const good = { token: token('x'), platform: 'ios', timeZone: LA_PAZ, language: 'es' }
    for (const bad of [{ token: 'https://evil.test' }, { timeZone: 'Mars/Base' }, { language: 'pt' }, { platform: 'web' }, { userId: randomUUID() }]) {
      expect((await ana.call('PUT', '/devices/current', { ...good, ...bad })).status).toBe(400)
    }
    expect((await api.call('PUT', '/devices/current', good)).status).toBe(401)
  })
})

test('what is personal is up to the phone, and at work only who has to do it is warned', async () => {
  const { ana, luis, a, l } = await couple()
  await save(ana, undefined, { dueAt: THREE })
  await at(THREE)
  expect(push.sent).toEqual([])
  api.clock.now = START
  const spaceId = await home('organization', [ana, 'owner'], [luis, 'member'])
  await save(ana, spaceId, { dueAt: '2026-12-30T20:00:00.000Z' })
  await save(ana, spaceId, { dueAt: '2026-12-30T20:00:00.000Z' }, { audience: { visibility: 'selected', with: [luis.user.id] } })
  await at('2026-12-30T20:00:00.000Z')
  expect(reached()).toEqual([a, a, l])
})

test('two servers at once warn only once, and none with the flag off', async () => {
  const { ana, a, l, spaceId } = await couple()
  await save(ana, spaceId, { dueAt: THREE })
  const other = await startApi({ push }, { FLAG_SERVER_NOTIFICATIONS: 'on', FLAG_SERIES: 'on' })
  const off = await startApi({ push })
  const none = await startApi({ push: null }, { FLAG_SERVER_NOTIFICATIONS: 'on', FLAG_SERIES: 'on' })
  for (const one of [api, other, off, none]) one.clock.now = new Date(THREE)
  await Promise.all([off, none].flatMap((one) => [one.notifier.drain(), one.jobs.drain()]))
  expect(await db.notification.count({ where: { memory: { spaceId } } })).toBe(0)
  await Promise.all([api.notifier.drain(), other.notifier.drain()])
  await Promise.all([api.jobs.drain(), other.jobs.drain()])
  expect(reached()).toEqual([a, l])
  expect((await none.call('GET', '/flags')).body.flags.serverNotifications).toBe(false)
  await Promise.all([other.close(), off.close(), none.close()])
})

test('who is warned is who can see it', async () => {
  const { ana, luis, spaceId } = await couple()
  const until = '2026-12-30T18:00:00.000Z'
  for (const audience of [{ visibility: 'space' }, { visibility: 'private' }, { visibility: 'selected', with: [luis.user.id] }, { visibility: 'space', until }]) {
    await save(ana, spaceId, { dueAt: THREE }, { audience })
  }
  const counts: number[] = []
  for (const now of [START, new Date(until)]) {
    for (const { user } of [ana, luis]) {
      const seen = await db.$queryRaw<object[]>`SELECT m.id FROM memories m WHERE ${isVisible(user.id, now)} ORDER BY m.id`
      expect(await db.$queryRaw`SELECT m.id FROM memories m JOIN memberships ms ON ms.space_id = m.space_id AND ms.user_id = ${user.id}::uuid WHERE ${seenByMember(now)} ORDER BY m.id`).toEqual(seen)
      counts.push(seen.length)
    }
  }
  expect(counts).toEqual([4, 3, 4, 2])
})

describe('the clocks of the world', () => {
  test.each([
    ['2026-12-31T03:59:59.999Z', '2026-12-30'], ['2026-12-30T22:59:59.999Z', '2026-12-30'], ['2026-12-30T23:59:59.999Z', '2026-12-30'],
    ['2026-12-30T18:29:59.999Z', '2026-12-30'], ['2026-12-30T14:59:59.999Z', '2026-12-30'], ['2026-07-01T06:59:59.999Z', '2026-06-30'],
  ])('a day that ends at %s is %s', (end, day) => expect(dayOfEnd(new Date(end))).toBe(day))

  test('nine in the morning, also around the change of time', () => {
    expect(alertTime(new Date(END_OF_DAY), false, LA_PAZ)).toEqual(NINE)
    expect(alertTime(new Date(THREE), true, 'Asia/Tokyo')).toEqual(new Date(THREE))
    expect(instantAt('2026-03-29', 9, 'Europe/Madrid').toISOString()).toBe('2026-03-29T07:00:00.000Z')
    expect(instantAt('2026-10-25', 9, 'Europe/Madrid').toISOString()).toBe('2026-10-25T08:00:00.000Z')
    expect(instantAt('2026-06-30', 9, 'Asia/Kolkata').toISOString()).toBe('2026-06-30T03:30:00.000Z')
    expect(dayIn(new Date('2026-12-31T03:00:00Z'), LA_PAZ)).toBe('2026-12-30')
    expect([isTimeZone(LA_PAZ), isTimeZone('Nowhere/City')]).toEqual([true, false])
  })

  test('long words are cut', () => expect(Array.from(wordsFor('due', 'es', '🙂'.repeat(300)).body)).toHaveLength(201))
})

test('the adapter of Expo sends it as one that replaces itself, and understands the answers', async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ data: [
    { status: 'ok', id: 't1' }, { status: 'error', details: { error: 'DeviceNotRegistered' } }, { status: 'error', details: { error: 'MessageRateExceeded' } }, { status: 'error', details: { error: 'MessageTooBig' } },
  ] })))
  vi.stubGlobal('fetch', fetch)
  const expo = new ExpoPush('key')
  const message = { token: token('x'), id: 'n1', title: 'T', body: 'B', data: { memoryId: 'm' } }
  expect(await expo.send([message, message, message, message])).toEqual([{ ticket: 't1' }, { problem: 'gone' }, { problem: 'later' }, { problem: 'refused' }])
  expect(JSON.parse(String(fetch.mock.calls[0]![1].body))[0]).toMatchObject({ to: token('x'), collapseId: 'n1', tag: 'n1', data: { memoryId: 'm' } })
  vi.stubGlobal('fetch', async () => new Response('', { status: 503 }))
  expect(await expo.send([message])).toEqual([{ problem: 'later' }])
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ data: { t1: { status: 'ok' }, t2: { status: 'error', details: { error: 'DeviceNotRegistered' } } } })))
  expect(await expo.gone(['t1', 't2'])).toEqual(['t2'])
})
