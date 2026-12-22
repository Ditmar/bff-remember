import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { vector } from '@electric-sql/pglite-pgvector'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import type { TestProject } from 'vitest/node'

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string
  }
}

/**
 * Starts an embedded Postgres and applies the real migrations. To test against
 * Docker instead, set TEST_DATABASE_URL to a database that can be filled with
 * test data.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  let url = process.env.TEST_DATABASE_URL
  let close = async () => {}
  if (!url) {
    const db = await PGlite.create({ extensions: { vector } })
    const server = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1', maxConnections: 50 })
    await server.start()
    const port = server.getServerConn().split(':').at(-1)
    url = `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?sslmode=disable`
    close = async () => {
      await server.stop()
      await db.close()
    }
  }
  await promisify(execFile)('npx', ['prisma', 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: url } })
  project.provide('databaseUrl', url)
  return close
}
