import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { vector } from '@electric-sql/pglite-pgvector'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import type { TestProject } from 'vitest/node'
import { oneAtATime } from './one-at-a-time.ts'

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string
  }
}

const ROOT = join(import.meta.dirname, '..')

/**
 * An empty embedded Postgres with the real migrations. `root`: the folder of the
 * API whose migrations are applied, if it is another version of it.
 */
export async function startDatabase(root = ROOT): Promise<{ url: string; close: () => Promise<void> }> {
  const db = await PGlite.create({ extensions: { vector } })
  const server = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1', maxConnections: 50 })
  await server.start()
  const proxy = await oneAtATime(Number(server.getServerConn().split(':').at(-1)))
  const { port } = proxy
  const url = `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?sslmode=disable`
  await migrate(url, root)
  return {
    url,
    async close() {
      await proxy.close()
      await server.stop()
      await db.close()
    },
  }
}

const migrate = (url: string, cwd: string) =>
  promisify(execFile)('npx', ['prisma', 'migrate', 'deploy'], { cwd, env: { ...process.env, DATABASE_URL: url } })

/**
 * The database of the tests. To test against Docker instead, set
 * TEST_DATABASE_URL to a database that can be filled with test data.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const given = process.env.TEST_DATABASE_URL
  if (given) await migrate(given, ROOT)
  const { url, close } = given ? { url: given, close: async () => {} } : await startDatabase()
  project.provide('databaseUrl', url)
  return close
}
