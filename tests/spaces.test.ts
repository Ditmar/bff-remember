import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { vector } from '@electric-sql/pglite-pgvector'
import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest'
import { connect, type PrismaClient } from '../src/adapters/persistence/prisma.ts'
import { startApi, type Api } from './helpers.ts'

type Person = Awaited<ReturnType<Api['signIn']>>
type Listed = { items: { id: string; text: string }[]; total: number }

let api: Api
let db: PrismaClient
beforeAll(async () => {
  api = await startApi()
  db = connect(inject('databaseUrl'))
})
afterAll(async () => {
  await api.close()
  await db.$disconnect()
})

/** Creating them has its own phase: here they are written in the database. */
async function share(kind: 'household' | 'organization', name: string, ...people: Person[]): Promise<string> {
  const { id } = await db.space.create({ data: { id: randomUUID(), kind, name, createdBy: people[0]!.user.id } })
  await db.membership.createMany({
    data: people.map(({ user }, index) => ({ spaceId: id, userId: user.id, role: index ? 'member' : 'owner' })),
  })
  return id
}
const texts = ({ body }: { body: Listed }) => body.items.map(({ text }) => text)
const found = async (person: Person, query: string, spaceId?: string) =>
  (await person.call('POST', '/search', { query, ...(spaceId && { spaceId }) })).body.results.map((r: { memory: { text: string } }) => r.memory.text)

describe('the spaces of a person', () => {
  test('are the personal one from the start, and those they are in', async () => {
    const [ana, luis] = [await api.signIn(), await api.signIn()]
    const personal = { id: ana.user.id, kind: 'personal', name: null, role: 'owner' }
    expect((await ana.call('GET', '/spaces')).body).toEqual({ items: [personal] })
    const work = await share('organization', 'Ferretería Sol', luis, ana)
    const home = await share('household', 'Casa', ana, luis)
    expect((await ana.call('GET', '/spaces')).body.items).toEqual([
      personal,
      { id: home, kind: 'household', name: 'Casa', role: 'owner' },
      { id: work, kind: 'organization', name: 'Ferretería Sol', role: 'member' },
    ])
  })

  test('need a session', async () => {
    expect((await api.call('GET', '/spaces')).status).toBe(401)
  })
})

describe('a memory', () => {
  test('stays in its space, and an app that names none only sees the personal one', async () => {
    const [ana, luis] = [await api.signIn(), await api.signIn()]
    const home = await share('household', 'Casa', ana, luis)
    await ana.call('POST', '/memories', { text: 'La escalera azul es mía' })
    const saved = await ana.call('POST', '/memories', { text: 'La escalera azul es de todos', spaceId: home, task: { dueAt: null } })
    expect(saved.status).toBe(201)
    await api.indexer.drain()

    expect(texts(await ana.call('GET', '/memories'))).toEqual(['La escalera azul es mía'])
    expect(texts(await ana.call('GET', '/memories?status=pending'))).toEqual([])
    expect(await found(ana, 'escalera azul')).toEqual(['La escalera azul es mía'])
    expect(texts(await luis.call('GET', '/memories'))).toEqual([])
    for (const person of [ana, luis]) {
      expect(texts(await person.call('GET', `/memories?spaceId=${home}`))).toEqual(['La escalera azul es de todos'])
      expect(texts(await person.call('GET', `/memories?spaceId=${home}&status=pending`))).toEqual(['La escalera azul es de todos'])
      expect(await found(person, 'escalera azul', home)).toEqual(['La escalera azul es de todos'])
      expect((await person.call('GET', `/memories/${saved.body.id}`)).status).toBe(200)
    }
    const { body: edited } = await luis.call('PATCH', `/memories/${saved.body.id}`, { text: 'La escalera es verde', updatedAt: saved.body.updatedAt })
    expect(edited.text).toBe('La escalera es verde')
    expect(texts(await ana.call('GET', `/memories?spaceId=${home}`))).toEqual(['La escalera es verde'])
  })

  test('is nothing to people who are not in its space, whatever they ask', async () => {
    const [ana, eva] = [await api.signIn(), await api.signIn()]
    const [home, other] = [await share('household', 'Casa', ana), await share('household', 'Casa', eva)]
    const item = { id: randomUUID(), text: 'pan', completed: false }
    const note = { text: 'Comprar pan para la cena', task: { dueAt: null }, checklist: [item] }
    const { body: mine } = await ana.call('POST', '/memories', { ...note, spaceId: home })
    await eva.call('POST', '/memories', { ...note, spaceId: other })
    await api.indexer.drain()
    const photo = await ana.upload(mine.id, randomUUID(), JPEG)
    expect(photo.status).toBe(201)

    const url = `/memories/${mine.id}`
    const missing = await eva.call('GET', `/memories/${randomUUID()}`)
    const tries = [
      await eva.call('GET', url),
      await eva.call('PATCH', url, { text: 'mío', updatedAt: mine.updatedAt }),
      await eva.call('DELETE', url),
      await eva.call('POST', `${url}/complete`),
      await eva.call('POST', `${url}/checklist/${item.id}/complete`),
      await eva.upload(mine.id, randomUUID(), JPEG),
    ]
    for (const answer of tries) expect(answer).toEqual(missing)
    expect((await eva.call('DELETE', `${url}/photos/${photo.body.id}`)).status).toBe(404)
    // The space of someone else is the same as one that does not exist.
    const nowhere = randomUUID()
    for (const spaceId of [home, nowhere]) {
      const answers = [
        await eva.call('GET', `/memories?spaceId=${spaceId}`),
        await eva.call('POST', '/memories', { text: 'dentro', spaceId }),
        await eva.call('POST', '/search', { query: 'pan', spaceId }),
      ]
      for (const { status, body } of answers) expect([status, body.error.message]).toEqual([404, "We couldn't find that space."])
    }
    expect((await eva.call('GET', `/memories?spaceId=${other}`)).body.total).toBe(1)
    expect(await found(eva, 'pan', other)).toHaveLength(1)
    expect((await ana.call('GET', url)).body).toMatchObject({ text: note.text, checklist: [{ completedAt: null }], task: { completedAt: null } })
    expect((await ana.call('GET', `/memories?spaceId=${home}`)).body.total).toBe(1)
  })

  test('is out of reach as soon as the person leaves, also in the queries themselves', async () => {
    const [ana, luis] = [await api.signIn(), await api.signIn()]
    const home = await share('household', 'Casa', ana, luis)
    const { body: note } = await luis.call('POST', '/memories', { text: 'La clave del portón', spaceId: home })
    await db.membership.delete({ where: { spaceId_userId: { spaceId: home, userId: luis.user.id } } })
    expect((await luis.call('GET', `/memories/${note.id}`)).status).toBe(404)
    expect((await luis.call('GET', `/memories?spaceId=${home}`)).status).toBe(404)
    expect((await ana.call('GET', `/memories/${note.id}`)).status).toBe(200)
  })

  test('cannot be taken over with its id', async () => {
    const [ana, luis] = [await api.signIn(), await api.signIn()]
    const home = await share('household', 'Casa', ana, luis)
    const body = { id: randomUUID(), text: 'de Ana', spaceId: home }
    expect((await ana.call('POST', '/memories', body)).status).toBe(201)
    expect((await ana.call('POST', '/memories', body)).status).toBe(200)
    expect((await luis.call('POST', '/memories', { ...body, text: 'de Luis' })).status).toBe(409)
  })
})

describe('the database', () => {
  test('lets nobody else into a personal space', async () => {
    const [ana, luis] = [await api.signIn(), await api.signIn()]
    const intruder = { spaceId: ana.user.id, userId: luis.user.id, role: 'member' }
    await expect(db.membership.create({ data: intruder })).rejects.toThrow(/personal space cannot be shared/)
  })

  test('deletes a space with its memories when the last person goes, and not before', async () => {
    const [ana, luis] = [await api.signIn(), await api.signIn()]
    const home = await share('household', 'Casa', ana, luis)
    await luis.call('POST', '/memories', { text: 'de Luis', spaceId: home })
    expect((await ana.call('DELETE', '/me')).status).toBe(204)
    expect(await db.space.count({ where: { id: { in: [ana.user.id, home] } } })).toBe(1)
    expect(texts(await luis.call('GET', `/memories?spaceId=${home}`))).toEqual(['de Luis'])
    expect((await luis.call('DELETE', '/me')).status).toBe(204)
    expect(await db.space.count({ where: { id: { in: [luis.user.id, home] } } })).toBe(0)
    expect(await db.memory.count({ where: { spaceId: home } })).toBe(0)
  })
})

describe('the migration', () => {
  const NEW = '20261230000000_spaces'
  const START = '2026-12-28T14:00:00.000Z'
  const folder = new URL('../prisma/', import.meta.url)
  const read = (path: string) => readFileSync(new URL(path, folder), 'utf8')

  test('gives everyone their space with everything as it was, can be repeated, and can be undone', async () => {
    const db = await PGlite.create({ extensions: { vector } })
    const names = readdirSync(new URL('migrations/', folder)).filter((name) => /^\d/.test(name) && name < NEW).sort()
    for (const name of names) await db.exec(read(`migrations/${name}/migration.sql`))
    const people = [randomUUID(), randomUUID()]
    for (const [index, id] of people.entries()) await db.query('INSERT INTO users (id, email) VALUES ($1, $2)', [id, `${index}@example.com`])
    const insert = (id: string, user: string) =>
      db.query(
        `INSERT INTO memories (id, user_id, text, is_task, due_at, due_has_time, mentioned_at, created_at, updated_at, next_index_at)
         VALUES ($1, $2, 'Dentist', true, $3, false, $3, $4, $4, $4)`,
        [id, user, '2026-12-30T03:59:59.999Z', START],
      )
    const ids = Array.from({ length: 5 }, () => randomUUID())
    for (const [index, id] of ids.entries()) await insert(id, people[index % 2]!)
    await db.query(`INSERT INTO checklist_items (memory_id, id, text, position) VALUES ($1, $2, 'pan', 0)`, [ids[0], randomUUID()])
    const everything = async () => ({
      memories: (await db.query<{ space_id?: string }>('SELECT * FROM memories ORDER BY id')).rows.map(({ space_id: _, ...rest }) => rest),
      items: (await db.query('SELECT * FROM checklist_items')).rows,
      users: (await db.query('SELECT * FROM users ORDER BY id')).rows,
    })
    const before = await everything()

    const migration = read(`migrations/${NEW}/migration.sql`)
    await db.exec(migration)
    // What moves the data can run again without moving anything.
    await db.exec(migration.slice(migration.indexOf('-- Everyone who was already here'), migration.indexOf('ALTER TABLE "memories" ALTER COLUMN')))
    expect(await everything()).toEqual(before)
    const count = async (sql: string) => (await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM ${sql}`)).rows[0]!.count
    expect(await count('memories WHERE space_id = user_id')).toBe(5)
    expect(await count(`spaces WHERE kind = 'personal'`)).toBe(2)
    expect(await count(`memberships WHERE role = 'owner' AND space_id = user_id`)).toBe(2)

    // A server from before knows nothing of spaces, and still works.
    const [newcomer, note] = [randomUUID(), randomUUID()]
    await db.query(`INSERT INTO users (id, email) VALUES ($1, 'new@example.com')`, [newcomer])
    await insert(note, newcomer)
    expect((await db.query('SELECT space_id FROM memories WHERE id = $1', [note])).rows).toEqual([{ space_id: newcomer }])

    const now = await everything()
    await db.exec(read(`rollback/${NEW}.sql`))
    expect(await everything()).toEqual(now)
    await insert(randomUUID(), newcomer)
    // And it can be applied again.
    await db.exec(migration)
    expect(await count('memories WHERE space_id = user_id')).toBe(7)
    await db.close()
  })
})

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46])
