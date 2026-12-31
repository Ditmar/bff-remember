import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest'
import { isVisible, visibleTo } from '../src/adapters/persistence/access.ts'
import { connect, type PrismaClient } from '../src/adapters/persistence/prisma.ts'
import { type Action, rolesOf, type SharedKind, sharedKinds, type Visibility } from '../src/domain/permissions.ts'
import type { Role } from '../src/domain/space.ts'
import { plusMinutes, startApi, type Api } from './helpers.ts'

type Person = Awaited<ReturnType<Api['signIn']>>

const START = new Date('2026-12-30T14:00:00.000Z')
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46])

let api: Api
let db: PrismaClient
beforeAll(async () => {
  api = await startApi()
  db = connect(inject('databaseUrl'))
})
beforeEach(() => void (api.clock.now = START))
afterAll(async () => {
  await api.close()
  await db.$disconnect()
})

async function spaceWith(kind: SharedKind, people: [Person, Role][]): Promise<string> {
  const { id } = await db.space.create({ data: { id: randomUUID(), kind, name: 'Casa' } })
  await db.membership.createMany({ data: people.map(([{ user }, role]) => ({ spaceId: id, userId: user.id, role })) })
  return id
}
const save = async (person: Person, body: object) => {
  const { status, body: saved } = await person.call('POST', '/memories', body)
  expect(status).toBe(201)
  return saved
}

/** Every way of learning something of a memory. All of them have to say the same. */
async function sees(person: Person, note: { id: string }, spaceId: string, word: string): Promise<boolean> {
  const search = await person.call('POST', '/search', { query: word, spaceId })
  const list = await person.call('GET', `/memories?spaceId=${spaceId}&limit=100`)
  const pending = await person.call('GET', `/memories?spaceId=${spaceId}&status=pending&limit=100`)
  const dated = await person.call('GET', `/memories?spaceId=${spaceId}&dateFrom=2026-12-31T00:00:00Z&dateTo=2027-01-01T00:00:00Z`)
  const has = (items: { id: string }[]) => items.some(({ id }) => id === note.id)
  const answers = [
    has(search.body.results.map((result: { memory: object }) => result.memory)),
    has(list.body.items),
    has(pending.body.items),
    has(dated.body.items),
    (await person.call('GET', `/memories/${note.id}`)).status === 200,
  ]
  for (const { body } of [list, pending, dated]) expect(body.total).toBe(body.items.length)
  expect(new Set(answers).size, JSON.stringify(answers)).toBe(1)
  return answers[0]!
}

const dated = { task: { dueAt: '2026-12-31T15:00:00.000Z' } }

describe.each(sharedKinds)('who sees a memory, in a %s', (kind) => {
  test('is only who has to, with any role', async () => {
    const author = await api.signIn()
    const roles = rolesOf[kind]
    const people: [Person, Role][] = []
    for (const role of roles) people.push([await api.signIn(), role])
    const [outsider, other] = [await api.signIn(), await api.signIn()]
    const spaceId = await spaceWith(kind, [[author, 'member'], ...people])
    const elsewhere = await spaceWith(kind, [[other, 'owner'], [outsider, 'member']])
    await save(other, { text: 'garantía secreta', spaceId: elsewhere, ...dated })

    const chosen = people[1]![0]
    const until = plusMinutes(START, 60).toISOString()
    const cases: [object, (person: Person) => boolean, (person: Person) => boolean][] = [
      [{ visibility: 'space' }, () => true, () => true],
      [{ visibility: 'private' }, () => false, () => false],
      [{ visibility: 'selected', with: [chosen.user.id] }, (p) => p === chosen, (p) => p === chosen],
      [{ visibility: 'space', until }, () => true, () => false],
      [{ visibility: 'selected', with: [chosen.user.id], until }, (p) => p === chosen, () => false],
    ]
    for (const [audience, now, later] of cases) {
      api.clock.now = START
      const note = await save(author, { text: 'garantía secreta', spaceId, audience, ...dated })
      await api.indexer.drain()
      for (const [time, expected] of [[START, now], [plusMinutes(START, 60), later]] as const) {
        // The session is short: a new one each time.
        api.clock.now = time
        for (const [person, role] of people) {
          const again = await api.signIn(person.email)
          expect(await sees(again, note, spaceId, 'garantía'), `${role} ${JSON.stringify(audience)}`).toBe(expected(person))
        }
        expect(await sees(await api.signIn(author.email), note, spaceId, 'garantía')).toBe(true)
        const stranger = await api.signIn(outsider.email)
        expect((await stranger.call('GET', `/memories/${note.id}`)).status).toBe(404)
        expect((await stranger.call('GET', `/memories?spaceId=${elsewhere}`)).body.total).toBe(1)
      }
      api.clock.now = START
      await author.call('DELETE', `/memories/${note.id}`)
    }
  })
})

describe('what each role can do', () => {
  /** Written here again on purpose: the table of the code has to say this. */
  const table: Record<SharedKind, Record<Action | 'create', Role[]>> = {
    household: {
      create: ['owner', 'admin', 'member'],
      edit: ['owner', 'admin', 'member'],
      complete: ['owner', 'admin', 'member'],
      delete: ['owner', 'admin'],
    },
    organization: {
      create: ['owner', 'admin', 'manager', 'supervisor', 'member', 'seller'],
      edit: ['owner', 'admin', 'manager', 'supervisor'],
      complete: ['owner', 'admin', 'manager', 'supervisor', 'member', 'seller'],
      delete: ['owner', 'admin', 'manager'],
    },
  }

  for (const kind of sharedKinds) {
    test.each(rolesOf[kind])(`${kind}: %s`, async (role) => {
      const [author, person] = [await api.signIn(), await api.signIn()]
      const spaceId = await spaceWith(kind, [[author, 'owner'], [person, role]])
      const may = (action: Action | 'create') => table[kind][action].includes(role)
      const item = { id: randomUUID(), text: 'pan', completed: false }
      const note = await save(author, { text: 'x', spaceId, task: { dueAt: null }, checklist: [item] })
      const url = `/memories/${note.id}`
      const status = async (method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: object) => (await person.call(method, path, body)).status

      expect(await status('POST', '/memories', { text: 'mío', spaceId })).toBe(may('create') ? 201 : 403)
      expect(await status('POST', `${url}/complete`)).toBe(may('complete') ? 200 : 403)
      expect(await status('POST', `${url}/checklist/${item.id}/complete`)).toBe(may('complete') ? 200 : 403)
      const { body: current } = await author.call('GET', url)
      expect(current.checklist[0].completedAt !== null).toBe(may('complete'))
      expect(await status('PATCH', url, { text: 'y', updatedAt: current.updatedAt })).toBe(may('edit') ? 200 : 403)
      const photo = randomUUID()
      expect((await person.upload(note.id, photo, JPEG)).status).toBe(may('edit') ? 201 : 403)
      if (!may('edit')) await author.upload(note.id, photo, JPEG)
      expect(await status('DELETE', `${url}/photos/${photo}`)).toBe(may('edit') ? 204 : 403)
      expect(await status('DELETE', url)).toBe(may('delete') ? 204 : 403)
      expect((await author.call('GET', url)).status).toBe(may('delete') ? 404 : 200)
    })
  }

  test('ends as soon as the role changes, also with what the person wrote', async () => {
    const [ana, luis] = [await api.signIn(), await api.signIn()]
    const spaceId = await spaceWith('household', [[ana, 'owner'], [luis, 'member']])
    const note = await save(luis, { text: 'x', spaceId })
    await db.membership.update({ where: { spaceId_userId: { spaceId, userId: luis.user.id } }, data: { role: 'viewer' } })
    expect((await luis.call('PATCH', `/memories/${note.id}`, { text: 'y', updatedAt: note.updatedAt })).status).toBe(403)
    expect((await luis.call('DELETE', `/memories/${note.id}`)).status).toBe(403)
    expect((await luis.call('GET', `/memories/${note.id}`)).status).toBe(200)
  })
})

describe('sharing', () => {
  test('is decided only by who wrote it, who is also the only one to know with whom', async () => {
    const [ana, luis, eva] = [await api.signIn(), await api.signIn(), await api.signIn()]
    const spaceId = await spaceWith('household', [[ana, 'member'], [luis, 'owner'], [eva, 'member']])
    const note = await save(ana, { text: 'Regalo', spaceId, audience: { visibility: 'selected', with: [luis.user.id] } })
    expect(note.shared).toEqual({ spaceId, authorId: ana.user.id, visibility: 'selected', with: [luis.user.id], until: null })
    const { body: seen } = await luis.call('GET', `/memories/${note.id}`)
    expect(seen.shared).toEqual({ spaceId, authorId: ana.user.id, visibility: 'selected', until: null })

    const everyone = { audience: { visibility: 'space' }, updatedAt: note.updatedAt }
    expect((await luis.call('PATCH', `/memories/${note.id}`, everyone)).status).toBe(403)
    // Editing the words does not change who sees it.
    const { body: edited } = await luis.call('PATCH', `/memories/${note.id}`, { text: 'Regalo azul', updatedAt: note.updatedAt })
    expect((await eva.call('GET', `/memories/${note.id}`)).status).toBe(404)
    const { body: moved } = await ana.call('PATCH', `/memories/${note.id}`, {
      audience: { visibility: 'selected', with: [eva.user.id] }, updatedAt: edited.updatedAt,
    })
    expect(moved.shared.with).toEqual([eva.user.id])
    expect((await luis.call('GET', `/memories/${note.id}`)).status).toBe(404)
    expect((await eva.call('GET', `/memories/${note.id}`)).body.text).toBe('Regalo azul')
  })

  test('is only with people of the space, for a time to come, and not in the personal one', async () => {
    const [ana, eva] = [await api.signIn(), await api.signIn()]
    const spaceId = await spaceWith('household', [[ana, 'owner']])
    const tries: [object, number][] = [
      [{ spaceId, audience: { visibility: 'selected', with: [eva.user.id] } }, 400],
      [{ spaceId, audience: { visibility: 'selected' } }, 400],
      [{ spaceId, audience: { visibility: 'space', with: [ana.user.id] } }, 400],
      [{ spaceId, audience: { visibility: 'space', until: START.toISOString() } }, 422],
      [{ audience: { visibility: 'space' } }, 400],
    ]
    for (const [body, status] of tries) expect((await ana.call('POST', '/memories', { text: 'x', ...body })).status).toBe(status)
  })

  test('ends when the person leaves, and coming back does not give it back', async () => {
    const [ana, luis] = [await api.signIn(), await api.signIn()]
    const spaceId = await spaceWith('household', [[ana, 'owner'], [luis, 'member']])
    const note = await save(ana, { text: 'x', spaceId, audience: { visibility: 'selected', with: [luis.user.id] } })
    await db.membership.delete({ where: { spaceId_userId: { spaceId, userId: luis.user.id } } })
    await db.membership.create({ data: { spaceId, userId: luis.user.id, role: 'member' } })
    expect((await luis.call('GET', `/memories/${note.id}`)).status).toBe(404)
  })

  test('needs a verified email', async () => {
    const [ana, unverified] = [await api.signIn(), await db.user.create({ data: { email: `${randomUUID()}@example.com` } })]
    const spaceId = await spaceWith('household', [[ana, 'owner']])
    const membership = { spaceId, userId: unverified.id, role: 'member' }
    await expect(db.membership.create({ data: membership })).rejects.toThrow(/verified email/)
  })
})

describe('the owner', () => {
  test('of a household who deletes the account leaves another one', async () => {
    const [ana, luis, eva] = [await api.signIn(), await api.signIn(), await api.signIn()]
    const spaceId = await spaceWith('household', [[ana, 'owner'], [luis, 'member'], [eva, 'admin']])
    expect((await ana.call('DELETE', '/me')).status).toBe(204)
    const roleOf = async (person: Person) => (await person.call('GET', '/spaces')).body.items.find(({ id }: { id: string }) => id === spaceId).role
    expect([await roleOf(luis), await roleOf(eva)]).toEqual(['member', 'owner'])
  })

  test('of an organization has to choose who, unless nobody else is there', async () => {
    const [ana, luis] = [await api.signIn(), await api.signIn()]
    const spaceId = await spaceWith('organization', [[ana, 'owner'], [luis, 'seller']])
    expect((await ana.call('DELETE', '/me')).status).toBe(409)
    expect((await ana.call('GET', `/memories?spaceId=${spaceId}`)).status).toBe(200)
    await db.membership.delete({ where: { spaceId_userId: { spaceId, userId: luis.user.id } } })
    expect((await ana.call('DELETE', '/me')).status).toBe(204)
    expect(await db.space.count({ where: { id: spaceId } })).toBe(0)
  })
})

test('the rule says the same in SQL and in Prisma, for everyone and every memory', async () => {
  const people = [await api.signIn(), await api.signIn(), await api.signIn()]
  const [ana, luis] = people as [Person, Person, Person]
  const spaceId = await spaceWith('household', [[ana, 'owner'], [luis, 'viewer']])
  const until = plusMinutes(START, 60).toISOString()
  for (const audience of [
    { visibility: 'space' }, { visibility: 'private' }, { visibility: 'selected', with: [luis.user.id] },
    { visibility: 'space', until }, { visibility: 'selected', with: [luis.user.id], until }, { visibility: 'selected', with: [ana.user.id] },
  ]) await save(ana, { text: 'x', spaceId, audience })
  await save(luis, { text: 'personal' })
  const seen: number[] = []
  for (const now of [START, new Date(until), plusMinutes(START, 61)]) {
    for (const { user } of people) {
      const inPrisma = await db.memory.findMany({ where: visibleTo(user.id, now), select: { id: true }, orderBy: { id: 'asc' } })
      const inSql = await db.$queryRaw<{ id: string }[]>`SELECT m.id FROM memories m WHERE ${isVisible(user.id, now)} ORDER BY m.id`
      expect(inSql).toEqual(inPrisma)
      seen.push(inSql.length)
    }
  }
  expect(seen).toEqual([6, 5, 0, 6, 3, 0, 6, 3, 0])
})

test('a personal memory says nothing of sharing, as before', async () => {
  const ana = await api.signIn()
  expect(await save(ana, { text: 'x' })).not.toHaveProperty('shared')
})

test('no query of memories forgets who asks', () => {
  /** They work for nobody in particular, or only read what another one already allowed. */
  const exempt = ['claim', 'complete', 'retryLater', 'find', 'replaceRead', 'toDomain', 'constructor', 'prisma-notifications.ts:add',
    // Someone leaves: it only moves what they wrote themselves, and `Members` decides who can do it.
    'prisma-members.ts:change']
  const folder = new URL('../src/adapters/persistence/', import.meta.url)
  const touches = /\b(?:FROM|UPDATE|INTO|JOIN|USING)\s+(?:memories|photos|documents|checklist_items|memory_shares|memory_facts)\b|\.(?:memory|photo|document|checklistItem|memoryShare|memoryFact)\.\w+\(/
  const asks = /\b(?:visibleTo|isVisible|allows|canSaveIn|seenByMember)\(/
  const checked: string[] = []
  for (const file of readdirSync(folder)) {
    const source = readFileSync(new URL(file, folder), 'utf8')
    // Each method, up to the start of the next one.
    const methods = source.split(/^(?= {2}(?:private |async )*\w+\()/m).slice(1)
    for (const body of methods) {
      const name = /\w+(?=\()/.exec(body)![0]
      if (!touches.test(body) || exempt.includes(name) || exempt.includes(`${file}:${name}`)) continue
      checked.push(name)
      // `listByDate` gets the condition already made.
      expect(asks.test(body) || name === 'listByDate', `${file}: ${name} does not ask who can see it`).toBe(true)
    }
  }
  expect(checked).toEqual(expect.arrayContaining(['create', 'get', 'list', 'save', 'setItemCompleted', 'delete', 'searchByMeaning', 'searchByKeywords', 'load', 'count', 'add', 'findBySource', 'resolve']))
})

// Only to know that the names of the table are these.
void (['space', 'selected', 'private'] satisfies Visibility[])
