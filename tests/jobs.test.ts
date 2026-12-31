import { randomUUID } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { vector } from '@electric-sql/pglite-pgvector'
import { readdirSync, readFileSync } from 'node:fs'
import { pino } from 'pino'
import { afterAll, beforeAll, beforeEach, expect, inject, test, vi } from 'vitest'
import { PrismaJobs } from '../src/adapters/persistence/prisma-jobs.ts'
import { connect, type PrismaClient } from '../src/adapters/persistence/prisma.ts'
import { type JobHandler, Jobs, MAX_ATTEMPTS, PermanentError } from '../src/application/jobs.ts'
import type { Job, NewJob } from '../src/application/ports.ts'
import { plusMinutes } from './helpers.ts'

const START = new Date('2026-12-30T14:00:00.000Z')
let db: PrismaClient
let queue: PrismaJobs
let now = START
let kind: string
beforeAll(() => {
  db = connect(inject('databaseUrl'))
  queue = new PrismaJobs(db)
})
beforeEach(() => {
  now = START
  kind = `test.${randomUUID()}`
})
afterAll(() => db.$disconnect())

const job = (key: string, more: Partial<NewJob> = {}): NewJob => ({ kind, key, payload: { id: key }, userId: null, runAt: START, ...more })
const worker = (handler: JobHandler, logger = pino({ level: 'silent' })) => {
  const jobs = new Jobs(queue, logger, () => now)
  jobs.on(kind, handler)
  return jobs
}
const waiting = () => db.job.findMany({ where: { kind }, orderBy: { key: 'asc' } })

test('does each job once, although several servers look for work', async () => {
  await queue.add(Array.from({ length: 35 }, (_, i) => job(String(i))))
  const done: string[] = []
  const servers = Array.from({ length: 3 }, () => worker(async ({ key }) => void done.push(key)))
  await Promise.all(servers.map((server) => server.drain()))
  expect(done).toHaveLength(35)
  expect(new Set(done).size).toBe(35)
  expect(await waiting()).toEqual([])
})

test('the same work is there once, and what is not due waits', async () => {
  const done: Job[] = []
  const jobs = worker(async (one) => void done.push(one))
  await queue.add([job('a', { runAt: plusMinutes(START, 10) })])
  await queue.add([job('a', { runAt: plusMinutes(START, 20), payload: { id: 'new' } })])
  now = plusMinutes(START, 15)
  await jobs.drain()
  expect(done).toEqual([])
  now = plusMinutes(START, 20)
  await jobs.drain()
  expect(done).toMatchObject([{ key: 'a', payload: { id: 'new' }, attempts: 1 }])
})

test('is done again if it was asked for while it was being done', async () => {
  let times = 0
  const jobs = worker(async () => {
    if (++times === 1) await queue.add([job('a')])
  })
  await queue.add([job('a')])
  await jobs.drain()
  expect(times).toBe(1)
  expect(await waiting()).toHaveLength(1)
  await jobs.drain()
  expect(times).toBe(2)
  expect(await waiting()).toEqual([])
})

test('tries again later, and in the end leaves it apart, without words of people in the log or the table', async () => {
  const logger = pino({ level: 'silent' })
  const error = vi.spyOn(logger, 'error')
  let times = 0
  const jobs = worker(async () => {
    times++
    throw new TypeError('la nota secreta')
  }, logger)
  await queue.add([job('a')])
  await jobs.drain()
  await jobs.drain()
  expect(times).toBe(1)
  expect((await waiting())[0]!.runAt > now).toBe(true)
  for (let i = 0; i < MAX_ATTEMPTS + 3; i++) {
    now = plusMinutes(now, 24 * 60)
    await jobs.drain()
  }
  expect(times).toBe(MAX_ATTEMPTS)
  const [left] = await waiting()
  expect(left).toMatchObject({ attempts: MAX_ATTEMPTS, error: 'TypeError' })
  expect(left!.failedAt).not.toBeNull()
  expect(JSON.stringify([error.mock.calls, left])).not.toContain('secreta')
  // Asking for it again starts over.
  await queue.add([job('a', { runAt: now })])
  await jobs.drain()
  expect(times).toBe(MAX_ATTEMPTS + 1)
})

test('does not insist when it is of no use, and one that fails does not stop the others', async () => {
  const done: string[] = []
  const jobs = worker(async ({ key }) => {
    if (key === 'bad') throw new PermanentError('no')
    done.push(key)
  })
  await queue.add([job('bad'), job('good')])
  await jobs.drain()
  expect(done).toEqual(['good'])
  expect(await waiting()).toMatchObject([{ key: 'bad', attempts: 1, error: 'PermanentError', failedAt: now }])
})

test('one left halfway by a server that died is done by another', async () => {
  await queue.add([job('a')])
  expect(await queue.claim([kind], 10, now, plusMinutes(now, 5))).toHaveLength(1)
  let times = 0
  const jobs = worker(async () => void times++)
  await jobs.drain()
  expect(times).toBe(0)
  now = plusMinutes(now, 6)
  await jobs.drain()
  expect(times).toBe(1)
})

test('leaves the kinds it does not know for a newer server', async () => {
  await queue.add([job('a')])
  const old = new Jobs(queue, pino({ level: 'silent' }), () => now)
  old.on('another', async () => {})
  await old.drain()
  expect(await waiting()).toMatchObject([{ attempts: 0 }])
})

test('the migration keeps the memories, can be undone and applied again', async () => {
  const NEW = '20261230200000_facts_and_jobs'
  const folder = new URL('../prisma/', import.meta.url)
  const read = (path: string) => readFileSync(new URL(path, folder), 'utf8')
  const pg = await PGlite.create({ extensions: { vector } })
  for (const name of readdirSync(new URL('migrations/', folder)).filter((name) => /^\d/.test(name) && name < NEW).sort()) {
    await pg.exec(read(`migrations/${name}/migration.sql`))
  }
  const user = randomUUID()
  await pg.query(`INSERT INTO users (id, email) VALUES ($1, 'ana@example.com')`, [user])
  const insert = () =>
    pg.query(`INSERT INTO memories (id, user_id, text, created_at, updated_at, next_index_at) VALUES ($1, $2, 'x', $3, $3, $3)`, [
      randomUUID(), user, START.toISOString(),
    ])
  await insert()
  const all = async () => (await pg.query<object>('SELECT * FROM memories ORDER BY id')).rows
  const before = await all()
  await pg.exec(read(`migrations/${NEW}/migration.sql`))
  expect(await all()).toEqual(before.map((row) => ({ ...row, source: 'app', source_id: null })))
  // A server from before still saves.
  await insert()
  await insert()
  await pg.exec(read(`rollback/${NEW}.sql`))
  expect(await all()).toHaveLength(3)
  await pg.exec(read(`migrations/${NEW}/migration.sql`))
  await pg.close()
})
