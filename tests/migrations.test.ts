import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { vector } from '@electric-sql/pglite-pgvector'
import { expect, test } from 'vitest'

const folder = new URL('../prisma/', import.meta.url)
const read = (path: string) => readFileSync(new URL(path, folder), 'utf8')

test('every migration with a rollback can be undone, newest first, and applied again, without losing a memory', async () => {
  const db = await PGlite.create({ extensions: { vector } })
  const names = readdirSync(new URL('migrations/', folder)).filter((name) => /^\d/.test(name)).sort()
  const columns = async () =>
    (await db.query(`SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 2`)).rows
  const history: unknown[] = []
  for (const name of names) {
    history.push(await columns())
    await db.exec(read(`migrations/${name}/migration.sql`))
  }
  const last = await columns()
  const user = randomUUID()
  await db.query(`INSERT INTO users (id, email) VALUES ($1, 'ana@example.com')`, [user])
  await db.query(`INSERT INTO memories (id, user_id, text, created_at, updated_at, next_index_at) VALUES ($1, $2, 'x', now(), now(), now())`, [randomUUID(), user])
  const undone = names.filter((name) => existsSync(new URL(`rollback/${name}.sql`, folder))).reverse()
  expect(undone.length).toBeGreaterThanOrEqual(4)
  expect(undone).toEqual(names.slice(-undone.length).reverse())
  for (const name of undone) {
    await db.exec(read(`rollback/${name}.sql`))
    expect(await columns(), name).toEqual(history[names.indexOf(name)])
  }
  for (const name of undone.toReversed()) await db.exec(read(`migrations/${name}/migration.sql`))
  expect(await columns()).toEqual(last)
  expect((await db.query('SELECT text FROM memories')).rows).toEqual([{ text: 'x' }])
  await db.close()
})
