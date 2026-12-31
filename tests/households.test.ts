import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest'
import { connect, type PrismaClient } from '../src/adapters/persistence/prisma.ts'
import { plusMinutes, startApi, type Api } from './helpers.ts'

type Person = Awaited<ReturnType<Api['signIn']>>
const START = new Date('2026-12-31T14:00:00.000Z')
const DAY = 24 * 60

let api: Api
let db: PrismaClient
beforeAll(async () => {
  api = await startApi({}, { FLAG_HOUSEHOLDS: 'on' })
  db = connect(inject('databaseUrl'))
})
beforeEach(() => void (api.clock.now = START))
afterAll(async () => {
  await api.close()
  await db.$disconnect()
})

const create = async (person: Person, name = 'Casa', more: object = {}): Promise<string> => {
  const { status, body } = await person.call('POST', '/spaces', { kind: 'household', name, ...more })
  expect(status).toBe(201)
  return body.id
}
const invite = (person: Person, home: string, email: string, role?: string) =>
  person.call('POST', `/spaces/${home}/invitations`, { email, ...(role && { role }) })
const join = async (owner: Person, home: string, person: Person, role = 'member', name: string | null = null) => {
  const { body } = await invite(owner, home, person.email, role)
  expect((await person.call('POST', `/invitations/${body.id}/accept`, { name })).status).toBe(200)
}
const save = async (person: Person, body: object) => {
  const { status, body: saved } = await person.call('POST', '/memories', body)
  expect(status).toBe(201)
  return saved
}
const texts = async (person: Person, spaceId?: string) =>
  (await person.call('GET', `/memories${spaceId ? `?spaceId=${spaceId}` : ''}`)).body.items.map((m: { text: string }) => m.text).sort()
const people = async (person: Person, home: string) =>
  (await person.call('GET', `/spaces/${home}`)).body.members.map((m: { name: string | null; role: string; isYou: boolean }) => [m.name, m.role, m.isYou])

describe('a household', () => {
  test('is made once, and its people see each other', async () => {
    const [ana, luis] = [await api.signIn(), await api.signIn()]
    const id = randomUUID()
    expect(await create(ana, 'Casa', { id, memberName: 'Ana' })).toBe(id)
    expect(await create(ana, 'Casa', { id, memberName: 'Ana' })).toBe(id)
    expect((await luis.call('POST', '/spaces', { id, kind: 'household', name: 'Otra' })).status).toBe(409)
    await join(ana, id, luis, 'member', 'Luis')
    expect(await people(luis, id)).toEqual([['Ana', 'owner', false], ['Luis', 'member', true]])
    expect((await luis.call('GET', '/spaces')).body.items.map((s: { name: string }) => s.name)).toEqual([null, 'Casa'])
    expect((await ana.call('PATCH', `/spaces/${id}`, { name: 'Casa del lago' })).body.name).toBe('Casa del lago')
    expect((await luis.call('PATCH', `/spaces/${id}`, { name: 'Mía' })).status).toBe(403)
    expect((await luis.call('PATCH', `/spaces/${id}/members/${luis.user.id}`, { name: 'Lucho' })).body.members[1].name).toBe('Lucho')
    expect((await ana.call('PATCH', `/spaces/${id}/members/${luis.user.id}`, { name: 'Otro' })).status).toBe(403)
  })

  test('is nothing to the rest', async () => {
    const [ana, eva] = [await api.signIn(), await api.signIn()]
    const home = await create(ana)
    const { body: invitation } = await invite(ana, home, 'otro@example.com')
    for (const [method, url, body] of [
      ['GET', `/spaces/${home}`], ['PATCH', `/spaces/${home}`, { name: 'x' }],
      ['PATCH', `/spaces/${home}/members/${ana.user.id}`, { role: 'viewer' }], ['DELETE', `/spaces/${home}/members/${ana.user.id}`],
      ['POST', `/spaces/${home}/invitations`, { email: eva.email }], ['DELETE', `/spaces/${home}/invitations/${invitation.id}`],
      ['POST', `/invitations/${invitation.id}/accept`], ['POST', `/invitations/${invitation.id}/decline`], ['GET', `/things?spaceId=${home}`],
    ] as const) {
      expect((await eva.call(method, url, body)).status, `${method} ${url}`).toBe(404)
    }
    expect((await ana.call('GET', `/spaces/${home}`)).body).toMatchObject({ members: [{ role: 'owner' }], invitations: [{ id: invitation.id }] })
  })

  test('needs a verified email, and the flag', async () => {
    const open = await startApi({}, { FLAG_HOUSEHOLDS: 'on', FLAG_EMAIL_VERIFICATION: 'off' })
    const ana = await api.signIn()
    const home = await create(ana)
    const email = `${randomUUID()}@example.com`
    await invite(ana, home, email)
    open.clock.now = START
    const { body: session } = await open.call('POST', '/auth/sessions/without-code', { email })
    const call = (method: 'GET' | 'POST', url: string, body?: object) => open.call(method, url, body, session.accessToken)
    expect((await call('GET', '/invitations')).body).toEqual({ items: [], verified: false })
    expect((await call('POST', '/spaces', { kind: 'household', name: 'x' })).body.error.code).toBe('email_not_verified')
    const { id } = (await db.invitation.findFirst({ where: { email } }))!
    expect((await call('POST', `/invitations/${id}/accept`)).body.error.code).toBe('email_not_verified')
    await open.close()

    const off = await startApi()
    off.clock.now = START
    const same = await off.signIn(ana.email)
    expect((await same.call('POST', '/spaces', { kind: 'household', name: 'x' })).body.error.code).toBe('feature_off')
    expect((await same.call('POST', `/spaces/${home}/invitations`, { email })).body.error.code).toBe('feature_off')
    // What there was goes on.
    expect((await same.call('GET', `/spaces/${home}`)).status).toBe(200)
    await off.close()
  })
})

describe('an invitation', () => {
  test('is only for that email, once, and for seven days', async () => {
    const [ana, luis] = [await api.signIn(), await api.signIn()]
    const home = await create(ana, 'Casa', { memberName: 'Ana' })
    const { body } = await invite(ana, home, luis.email.toUpperCase())
    expect((await luis.call('GET', '/invitations')).body).toEqual({
      verified: true,
      items: [{ id: body.id, spaceId: home, kind: 'household', spaceName: 'Casa', role: 'member', invitedBy: 'Ana', expiresAt: body.expiresAt }],
    })
    // Invited again: the first one no longer counts.
    const { body: second } = await invite(ana, home, luis.email, 'viewer')
    expect((await luis.call('POST', `/invitations/${body.id}/accept`)).status).toBe(404)

    api.clock.now = plusMinutes(START, 7 * DAY)
    const later = await api.signIn(luis.email)
    expect((await later.call('GET', '/invitations')).body.items).toEqual([])
    expect((await later.call('POST', `/invitations/${second.id}/accept`)).status).toBe(404)

    const again = await api.signIn(ana.email)
    const { body: third } = await invite(again, home, luis.email)
    expect((await later.call('POST', `/invitations/${third.id}/accept`)).body).toEqual({ id: home, kind: 'household', name: 'Casa', role: 'member' })
    expect((await later.call('POST', `/invitations/${third.id}/accept`)).status).toBe(404)
    expect((await invite(again, home, luis.email)).status).toBe(409)
  })

  test('can be declined, or taken back', async () => {
    const [ana, luis] = [await api.signIn(), await api.signIn()]
    const home = await create(ana)
    const { body: one } = await invite(ana, home, luis.email)
    expect((await luis.call('POST', `/invitations/${one.id}/decline`)).status).toBe(204)
    const { body: two } = await invite(ana, home, luis.email)
    expect((await ana.call('DELETE', `/spaces/${home}/invitations/${two.id}`)).status).toBe(204)
    expect((await luis.call('POST', `/invitations/${two.id}/accept`)).status).toBe(404)
    expect((await luis.call('GET', `/spaces/${home}`)).status).toBe(404)
  })
})

describe('who can do what with the people', () => {
  test('the owner everything, an administrator only with those below, the rest nothing', async () => {
    const [ana, eva, luis, leo] = [await api.signIn(), await api.signIn(), await api.signIn(), await api.signIn()]
    const home = await create(ana)
    await join(ana, home, eva, 'admin')
    await join(ana, home, luis, 'member')
    await join(eva, home, leo, 'viewer')
    const role = async (by: Person, of: Person, to: string) => (await by.call('PATCH', `/spaces/${home}/members/${of.user.id}`, { role: to })).status
    expect(await role(luis, leo, 'member')).toBe(403)
    expect(await role(eva, leo, 'member')).toBe(200)
    expect(await role(eva, leo, 'admin')).toBe(403)
    expect(await role(eva, ana, 'member')).toBe(403)
    expect(await role(eva, eva, 'owner')).toBe(403)
    expect(await role(ana, luis, 'seller')).toBe(400)
    expect((await invite(eva, home, 'nueva@example.com', 'admin')).status).toBe(403)
    expect((await invite(ana, home, 'nueva@example.com', 'owner')).status).toBe(400)
    expect((await invite(luis, home, 'nueva@example.com')).status).toBe(403)
    expect((await luis.call('GET', `/spaces/${home}`)).body.invitations).toEqual([])
    expect((await luis.call('DELETE', `/spaces/${home}/members/${leo.user.id}`)).status).toBe(403)
    expect((await eva.call('DELETE', `/spaces/${home}/members/${ana.user.id}`)).status).toBe(403)
    // The last owner names another one first.
    expect(await role(ana, ana, 'member')).toBe(409)
    expect(await role(ana, eva, 'owner')).toBe(200)
    expect(await role(ana, ana, 'member')).toBe(200)
    expect(await role(ana, eva, 'member')).toBe(403)
  })

  test('two owners who step down at once leave one', async () => {
    const [ana, luis] = [await api.signIn(), await api.signIn()]
    const home = await create(ana)
    await join(ana, home, luis, 'admin')
    await ana.call('PATCH', `/spaces/${home}/members/${luis.user.id}`, { role: 'owner' })
    const down = await Promise.all([ana, luis].map((p) => p.call('PATCH', `/spaces/${home}/members/${p.user.id}`, { role: 'member' })))
    expect(down.map(({ status }) => status).sort()).toEqual([200, 409])
  })
})

describe('leaving a household', () => {
  test('leaves there what was for everyone, and takes the rest to the personal space', async () => {
    const [ana, luis, eva] = [await api.signIn(), await api.signIn(), await api.signIn()]
    const home = await create(ana)
    await join(ana, home, luis)
    await join(ana, home, eva)
    const audience = (visibility: string, more: object = {}) => ({ audience: { visibility, ...more } })
    await save(luis, { text: 'de todos', spaceId: home })
    const mine = await save(luis, { text: 'privada', spaceId: home, ...audience('private') })
    await save(luis, { text: 'para Ana', spaceId: home, ...audience('selected', { with: [ana.user.id] }) })
    await save(luis, { text: 'hasta mañana', spaceId: home, ...audience('space', { until: plusMinutes(START, DAY).toISOString() }) })
    await save(ana, { text: 'para Luis', spaceId: home, ...audience('selected', { with: [luis.user.id] }) })
    expect(await texts(ana, home)).toEqual(['de todos', 'hasta mañana', 'para Ana', 'para Luis'])

    expect((await ana.call('DELETE', `/spaces/${home}/members/${luis.user.id}`)).status).toBe(204)
    expect(await texts(ana, home)).toEqual(['de todos', 'para Luis'])
    expect(await texts(luis)).toEqual(['hasta mañana', 'para Ana', 'privada'])
    expect((await luis.call('GET', `/memories/${mine.id}`)).body.shared).toBeUndefined()
    expect((await luis.call('GET', `/memories?spaceId=${home}`)).status).toBe(404)
    // Coming back doesn't give back what someone shared with them before.
    await join(ana, home, luis)
    expect(await texts(luis, home)).toEqual(['de todos'])
  })

  test('the last person takes all of theirs, and the household is gone', async () => {
    const [ana, luis] = [await api.signIn(), await api.signIn()]
    const home = await create(ana)
    await join(ana, home, luis, 'member')
    await save(ana, { text: 'de Ana', spaceId: home })
    await save(luis, { text: 'de Luis', spaceId: home })
    expect((await ana.call('DELETE', `/spaces/${home}/members/${ana.user.id}`)).status).toBe(204)
    // Someone always answers for it.
    expect(await people(luis, home)).toEqual([[null, 'owner', true]])
    await luis.call('DELETE', `/spaces/${home}/members/${luis.user.id}`)
    expect(await texts(luis)).toEqual(['de Luis'])
    expect(await texts(ana)).toEqual([])
    expect(await db.space.count({ where: { id: home } })).toBe(0)
  })
})

describe('taking a memory to another space', () => {
  test('is only for who wrote it, and takes all it has', async () => {
    const [ana, luis] = [await api.signIn(), await api.signIn()]
    const home = await create(ana)
    await join(ana, home, luis)
    const note = await save(ana, { text: 'Factura de la lavadora', item: 'Lavadora' })
    await ana.upload(note.id, randomUUID(), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]))
    await api.indexer.drain()
    const move = (by: Person, body: object) => by.call('POST', `/memories/${note.id}/move`, body)
    expect((await move(luis, { spaceId: home, updatedAt: note.updatedAt })).status).toBe(404)
    expect((await move(ana, { spaceId: randomUUID(), updatedAt: note.updatedAt })).status).toBe(404)
    expect((await move(ana, { spaceId: home, updatedAt: START.toISOString().replace('.000', '.001') })).status).toBe(409)

    const moved = await move(ana, { spaceId: home, updatedAt: note.updatedAt, audience: { visibility: 'selected', with: [luis.user.id] } })
    expect(moved.body).toMatchObject({ indexed: true, photos: [{}], shared: { spaceId: home, visibility: 'selected', with: [luis.user.id] } })
    expect(await texts(luis, home)).toEqual(['Factura de la lavadora'])
    expect(await texts(ana)).toEqual([])
    expect((await move(luis, { updatedAt: moved.body.updatedAt })).status).toBe(403)

    const back = await move(ana, { updatedAt: moved.body.updatedAt })
    expect(back.status).toBe(200)
    expect(back.body.shared).toBeUndefined()
    expect(await texts(luis, home)).toEqual([])
    expect((await luis.call('GET', `/memories/${note.id}`)).status).toBe(404)
  })

  test('is not possible where one only reads', async () => {
    const [ana, luis] = [await api.signIn(), await api.signIn()]
    const home = await create(ana)
    await join(ana, home, luis, 'viewer')
    const note = await save(luis, { text: 'mía' })
    expect((await luis.call('POST', `/memories/${note.id}/move`, { spaceId: home, updatedAt: note.updatedAt })).status).toBe(403)
    expect((await luis.call('POST', '/memories', { text: 'x', spaceId: home })).status).toBe(403)
  })
})
