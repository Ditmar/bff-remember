/**
 * The real server, `src/main.ts`, ready to try the app against it without
 * Docker, keys, email or a real photo storage. Everything is lost on closing it.
 *   npx tsx tests/local-api.ts          on port 3333, with suggestions, households and companies
 *   npx tsx tests/local-api.ts --off    without them
 * It never reads .env. The login codes are printed in the terminal.
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { startDatabase } from './database.ts'

interface Options {
  /** 0: any that is free. */
  port?: number
  suggestions?: boolean
  /** Whether the app is told to send the date that the words mention. It is by default. */
  mentionedDates?: boolean
  /** Households, documents and reading what memories say, without any AI. */
  households?: boolean
  companies?: boolean
  webOrigins?: string
  /** The folder of the API, if it is another version of it. */
  root?: string
}

export async function startLocalApi({ port = 0, suggestions = true, mentionedDates = true, households = false, companies = false, webOrigins = '', root = join(import.meta.dirname, '..') }: Options = {}) {
  const database = await startDatabase(root)
  const storage = await startPhotoStorage()
  const usedPort = port || (await freePort())
  const { PATH, HOME, TZ } = process.env
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    cwd: root,
    env: {
      PATH, HOME, ...(TZ && { TZ }),
      // Not .env: it may have the keys of real services.
      DOTENV_PATH: '/dev/null',
      DOTENV_CONFIG_PATH: '/dev/null',
      PORT: String(usedPort),
      DATABASE_URL: database.url,
      CODE_SECRET: 'only-for-a-server-that-is-thrown-away',
      EMBEDDINGS: 'local',
      EMAIL: 'console',
      WEB_ORIGINS: webOrigins,
      PHOTOS_ENDPOINT: storage.url,
      PHOTOS_BUCKET: 'photos',
      PHOTOS_ACCESS_KEY_ID: 'made-up',
      PHOTOS_SECRET_ACCESS_KEY: 'made-up',
      // An API from before this flag does not start with its variable.
      ...(suggestions && { FLAG_SUGGESTIONS: 'on' }),
      ...(households && { FLAG_HOUSEHOLDS: 'on', FLAG_DOCUMENTS: 'on', FLAG_FACT_READING: 'on' }),
      ...(companies && { FLAG_COMPANIES: 'on' }),
      ...(!mentionedDates && { FLAG_MENTIONED_DATES: 'off' }),
    },
  })
  let output = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => void (output += data))
  const url = `http://localhost:${usedPort}`
  try {
    await untilReady(url, child)
  } catch {
    throw new Error(`The API did not start:\n${output}`)
  }
  return {
    url,
    /** Everything it has written, codes included. */
    output: () => output,
    codeFor: (email: string) => output.split(`Login code for ${email}: `).at(-1)?.slice(0, 6),
    photos: storage.files,
    async close() {
      child.kill('SIGTERM')
      if (child.exitCode === null) await once(child, 'exit')
      storage.close()
      await database.close()
    },
  }
}

/** Enough of the S3 API for one bucket: it does not check who asks. */
async function startPhotoStorage() {
  const files = new Map<string, { bytes: Buffer; type: string }>()
  const server = createServer(async (req, res) => {
    const key = new URL(req.url ?? '', 'http://storage').pathname
    if (req.method === 'PUT') {
      files.set(key, { bytes: Buffer.concat(await req.toArray()), type: req.headers['content-type'] ?? '' })
      return res.end()
    }
    if (req.method === 'DELETE') {
      files.delete(key)
      return res.writeHead(204).end()
    }
    const file = files.get(key)
    if (!file) return res.writeHead(404).end()
    res.writeHead(200, { 'content-type': file.type }).end(file.bytes)
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const close = () => {
    server.close()
    server.closeAllConnections()
  }
  return { files, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close }
}

async function freePort(): Promise<number> {
  const server = createServer().listen(0)
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  server.close()
  return port
}

async function untilReady(url: string, child: ChildProcess): Promise<void> {
  for (let tries = 0; tries < 100 && child.exitCode === null; tries++) {
    const isReady = await fetch(`${url}/v1/health`).then(({ ok }) => ok, () => false)
    if (isReady) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('Not ready')
}

if (process.argv[1] === import.meta.filename) {
  const { values } = parseArgs({
    options: { off: { type: 'boolean' }, port: { type: 'string', default: '3333' }, origins: { type: 'string', default: 'http://localhost:8081' }, root: { type: 'string' } },
  })
  const api = await startLocalApi({ port: Number(values.port), suggestions: !values.off, households: !values.off, companies: !values.off, webOrigins: values.origins, ...(values.root && { root: values.root }) })
  console.log(`Ready on ${api.url}. Press Ctrl+C to close it.`)
  let written = 0
  const timer = setInterval(() => {
    process.stdout.write(api.output().slice(written))
    written = api.output().length
  }, 300)
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      clearInterval(timer)
      void api.close().then(() => process.exit(0))
    })
  }
}
