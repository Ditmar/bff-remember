import { randomUUID } from 'node:crypto'
import type { FastifyBaseLogger } from 'fastify'
import { pino } from 'pino'
import { inject } from 'vitest'
import { compose, type Overrides } from '../src/composition.ts'
import { readConfig } from '../src/config.ts'

/** A photo storage in memory, that can fail on demand. */
export function memoryStorage() {
  const files = new Map<string, { bytes: Uint8Array; contentType: string }>()
  const storage = {
    files,
    failing: false,
    async put(key: string, bytes: Uint8Array, contentType: string) {
      if (storage.failing) throw new Error('The storage is down')
      files.set(key, { bytes, contentType })
    },
    async get(key: string) {
      const file = files.get(key)
      if (storage.failing || !file) throw new Error('The storage is down')
      return file.bytes
    },
    async delete(key: string) {
      if (storage.failing) throw new Error('The storage is down')
      files.delete(key)
    },
    url: async (key: string) => `https://photos.test/${key}`,
  }
  return storage
}

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/** The whole API with a real database and an in-memory mailbox. */
export async function startApi(
  overrides: Overrides = {},
  env: Record<string, string> = {},
  logger: FastifyBaseLogger = pino({ level: 'silent' }),
) {
  const mailbox = new Map<string, string>()
  const clock = { now: new Date() }
  const storage = memoryStorage()
  const app = await compose(
    readConfig({ DATABASE_URL: inject('databaseUrl'), CODE_SECRET: 'x'.repeat(32), ...env }),
    logger,
    {
      email: { sendCode: async (email, code) => void mailbox.set(email, code) },
      clock: () => clock.now,
      photoStorage: storage,
      ...overrides,
    },
  )

  let ip = 0
  const newIp = () => `10.0.${(ip >> 8) & 255}.${ip++ & 255}`
  // One IP per request unless given: rate limiting has its own tests.
  async function call(method: Method, url: string, body?: object, token?: string, remoteAddress = newIp()) {
    const res = await app.server.inject({
      method,
      url: `/v1${url}`,
      remoteAddress,
      ...(body && { payload: body }),
      ...(token && { headers: { authorization: `Bearer ${token}` } }),
    })
    return { status: res.statusCode, body: res.body ? res.json() : null }
  }

  /** Asks for a code and returns what is needed to sign in with it. */
  async function requestCode(email: string, remoteAddress?: string) {
    const { body } = await call('POST', '/auth/codes', { email }, undefined, remoteAddress)
    return { codeId: body.codeId as string, code: mailbox.get(email)! }
  }

  async function signIn(email = `${randomUUID()}@example.com`) {
    const { body } = await call('POST', '/auth/sessions', await requestCode(email))
    return {
      ...body,
      email,
      call: (m: Method, url: string, data?: object) => call(m, url, data, body.accessToken),
      /** Sends a photo as the app does: the image itself, with its type. */
      async upload(memoryId: string, photoId: string, bytes: Buffer, type = 'image/jpeg') {
        const res = await app.server.inject({
          method: 'PUT',
          url: `/v1/memories/${memoryId}/photos/${photoId}`,
          remoteAddress: newIp(),
          headers: { authorization: `Bearer ${body.accessToken}`, 'content-type': type },
          payload: bytes,
        })
        return { status: res.statusCode, body: res.body ? res.json() : null }
      },
    }
  }

  return { ...app, mailbox, clock, storage, call, requestCode, signIn }
}

export type Api = Awaited<ReturnType<typeof startApi>>

export const plusMinutes = (date: Date, minutes: number) => new Date(date.getTime() + minutes * 60_000)
