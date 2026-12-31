import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest'
import { connect, type PrismaClient } from '../src/adapters/persistence/prisma.ts'
import type { PushMessage } from '../src/application/ports.ts'
import { isWarrantyTime, warrantyWords } from '../src/domain/notification.ts'
import { pdf } from './files.ts'
import { startApi, type Api } from './helpers.ts'

type Person = Awaited<ReturnType<Api['signIn']>>
/** 8:00 in La Paz. */
const START = new Date('2026-12-31T12:00:00.000Z')
const sent: PushMessage[] = []

let api: Api
let db: PrismaClient
beforeAll(async () => {
  api = await startApi(
    { push: { send: async (all) => all.map((one) => (sent.push(one), { ticket: randomUUID() })), gone: async () => [] } },
    { FLAG_HOUSEHOLDS: 'on', FLAG_DOCUMENTS: 'on', FLAG_SERVER_NOTIFICATIONS: 'on' },
  )
  db = connect(inject('databaseUrl'))
})
beforeEach(async () => {
  api.clock.now = START
  sent.length = 0
  await db.memory.deleteMany()
  await db.job.deleteMany()
})
afterAll(async () => {
  await api.close()
  await db.$disconnect()
})

async function household() {
  const [ana, luis] = [await api.signIn(), await api.signIn()]
  const { body: home } = await ana.call('POST', '/spaces', { kind: 'household', name: 'Casa' })
  const { body: invitation } = await ana.call('POST', `/spaces/${home.id}/invitations`, { email: luis.email })
  await luis.call('POST', `/invitations/${invitation.id}/accept`)
  return { ana, luis, spaceId: home.id as string }
}
const save = async (person: Person, body: object) => (await person.call('POST', '/memories', body)).body
const say = (person: Person, id: string, kind: string, value: string) => person.call('POST', `/memories/${id}/facts`, { kind, value })
const things = async (person: Person, spaceId?: string) => (await person.call('GET', `/things${spaceId ? `?spaceId=${spaceId}` : ''}`)).body.items
async function attach(person: Person, memoryId: string, name: string) {
  const res = await api.server.inject({
    method: 'PUT', url: `/v1/memories/${memoryId}/documents/${randomUUID()}?name=${encodeURIComponent(name)}`,
    headers: { authorization: `Bearer ${person.accessToken}`, 'content-type': 'application/pdf' }, payload: Buffer.from(pdf(['Lavadora'])),
  })
  expect(res.statusCode, res.body).toBe(201)
}

describe('the things of the house', () => {
  test('join the invoice, the manual and what people say of the same one, for all who can see them', async () => {
    const { ana, luis, spaceId } = await household()
    const invoice = await save(ana, { text: 'Factura de la lavadora', item: 'Lavadora', spaceId })
    await attach(ana, invoice.id, 'factura.pdf')
    expect((await say(ana, invoice.id, 'purchase_date', '2026-01-03')).status).toBe(200)
    const manual = await save(luis, { text: 'El manual', item: 'la lavadora', spaceId })
    await attach(luis, manual.id, 'manual.pdf')
    expect((await things(luis, spaceId))[0].warranty).toBeNull()
    await say(luis, manual.id, 'warranty_months', '24')
    await save(ana, { text: 'Hace ruido al centrifugar', item: 'lavadora', spaceId })
    await save(ana, { text: 'Las llaves están en el cajón', item: 'llaves', spaceId })

    const [washer, ...rest] = await things(luis, spaceId)
    expect(rest).toEqual([])
    expect(washer).toMatchObject({ warranty: { until: '2028-01-03', certain: true, missing: null }, conflicts: [] })
    expect(washer.memories).toHaveLength(3)
    expect(washer.memories.flatMap((m: { documents?: { name: string }[] }) => m.documents ?? []).map((d: { name: string }) => d.name).sort()).toEqual(['factura.pdf', 'manual.pdf'])
    expect(await things(ana)).toEqual([])
  })

  test('say nothing of what someone keeps for themselves', async () => {
    const { ana, luis, spaceId } = await household()
    const invoice = await save(ana, { text: 'Regalo para Luis', item: 'Reloj', spaceId, audience: { visibility: 'private' } })
    await say(ana, invoice.id, 'warranty_until', '2028-01-03')
    expect(await things(ana, spaceId)).toHaveLength(1)
    expect(await things(luis, spaceId)).toEqual([])
    expect((await say(luis, invoice.id, 'warranty_until', '2027-01-03')).status).toBe(404)
  })

  test('two different dates are asked, never chosen', async () => {
    const { ana, spaceId } = await household()
    const [one, two] = [await save(ana, { text: 'a', item: 'Horno', spaceId }), await save(ana, { text: 'b', item: 'horno', spaceId })]
    await say(ana, one.id, 'purchase_date', '2026-01-03')
    await say(ana, two.id, 'purchase_date', '2026-02-03')
    await say(ana, two.id, 'warranty_months', '12')
    expect((await things(ana, spaceId))[0]).toMatchObject({ warranty: null, conflicts: ['purchase_date'] })
    await say(ana, one.id, 'purchase_date', '2026-02-03')
    expect((await things(ana, spaceId))[0]).toMatchObject({ warranty: { until: '2027-02-03' }, conflicts: [] })
  })
})

describe('what a person says by hand', () => {
  test('is certain, takes the place of what was said before and has to make sense', async () => {
    const ana = await api.signIn()
    const { id } = await save(ana, { text: 'Lavadora nueva', item: 'Lavadora' })
    await say(ana, id, 'purchase_date', '2026-01-03')
    const { body } = await say(ana, id, 'purchase_date', '2026-01-04')
    expect(body.facts).toMatchObject([{ kind: 'purchase_date', value: '2026-01-04', status: 'confirmed', source: { type: 'person' } }])
    // Back to the first one: it was rejected, and now it is right.
    expect((await say(ana, id, 'purchase_date', '2026-01-03')).body.facts.map((f: { value: string }) => f.value)).toEqual(['2026-01-03'])
    for (const [kind, value] of [['purchase_date', '2026-02-30'], ['purchase_date', 'ayer'], ['warranty_months', '0'], ['total', 'mucho'], ['loan', 'x']] as const) {
      expect((await say(ana, id, kind, value)).status, value).toBe(400)
    }
    const [fact] = (await ana.call('GET', `/memories/${id}`)).body.facts
    expect((await ana.call('POST', `/memories/${id}/facts/${fact.id}/confirm`, { value: 'ayer' })).status).toBe(400)
    // Changing the words doesn't take it away.
    const now = (await ana.call('GET', `/memories/${id}`)).body
    expect((await ana.call('PATCH', `/memories/${id}`, { text: 'Lavadora', updatedAt: now.updatedAt })).body.facts).toHaveLength(1)
  })
})

describe('a warranty that ends', () => {
  const register = (person: Person, language: string, showsContent = false) =>
    person.call('PUT', '/devices/current', { token: `ExponentPushToken[${randomUUID()}]`, platform: 'ios', timeZone: 'America/La_Paz', language, showsContent })
  const at = async (when: string) => {
    api.clock.now = new Date(when)
    await api.notifier.drain()
    await api.jobs.drain()
  }

  test('is told once to each one who sees it, in its last month and in the morning', async () => {
    const { ana, luis, spaceId } = await household()
    await register(ana, 'es', true)
    await register(luis, 'en')
    const { id } = await save(ana, { text: 'Factura', item: 'Lavadora', spaceId })
    await say(ana, id, 'warranty_until', '2027-01-31')
    await at('2026-12-31T23:00:00Z')
    expect(sent).toEqual([])
    await at('2027-01-01T12:30:00Z')
    expect(sent).toEqual([])
    await at('2027-01-01T13:30:00Z')
    expect(sent.map(({ title, body }) => `${title} · ${body}`).sort()).toEqual([
      'Garantía · Lavadora: la garantía vence el 31 de enero de 2027.',
      'Warranty · A warranty ends soon.',
    ])
    expect(sent[0]!.data.memoryId).toBe(id)
    await at('2027-01-02T14:00:00Z')
    expect(sent).toHaveLength(2)
  })

  test('is told of the personal space too, and not if it was corrected, deleted or kept for oneself', async () => {
    const { ana, luis, spaceId } = await household()
    await register(ana, 'es')
    await register(luis, 'es')
    const own = await save(ana, { text: 'Mi cámara', item: 'Cámara' })
    await say(ana, own.id, 'warranty_until', '2027-01-10')
    const hidden = await save(ana, { text: 'Regalo', item: 'Reloj', spaceId, audience: { visibility: 'private' } })
    await say(ana, hidden.id, 'warranty_until', '2027-01-10')
    const wrong = await save(ana, { text: 'Horno', item: 'Horno', spaceId })
    await say(ana, wrong.id, 'warranty_until', '2027-01-10')
    await say(ana, wrong.id, 'warranty_until', '2029-01-10')
    // Corrected when its warning was already waiting.
    const waiting = await db.notification.create({
      data: { userId: ana.user.id, memoryId: wrong.id, kind: 'warranty', key: `warranty:${wrong.id}:2027-01-10`, createdAt: START },
    })
    await db.job.create({ data: { kind: 'notification.send', key: waiting.id, payload: { id: waiting.id }, runAt: START } })
    await at('2026-12-31T14:00:00Z')
    expect(sent.map(({ data }) => data.memoryId).sort()).toEqual([own.id, hidden.id].sort())
    expect(new Set(sent.map(({ data }) => data.owner))).toEqual(new Set([ana.user.id]))
  })

  test('the time is right in each place', () => {
    expect(isWarrantyTime('2027-01-31', new Date('2027-01-01T01:30:00Z'), 'Asia/Tokyo')).toBe(true)
    expect(isWarrantyTime('2027-01-31', new Date('2027-01-01T01:30:00Z'), 'America/La_Paz')).toBe(false)
    expect(isWarrantyTime('2027-01-31', new Date('2027-01-31T20:00:00Z'), 'America/La_Paz')).toBe(true)
    expect(isWarrantyTime('2027-01-31', new Date('2027-02-01T14:00:00Z'), 'America/La_Paz')).toBe(false)
    expect(warrantyWords('en', 'Oven', '2027-01-31')).toBe('Oven: the warranty ends on January 31, 2027.')
  })
})
