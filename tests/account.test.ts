import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { plusMinutes, startApi, type Api } from './helpers.ts'

let api: Api
beforeAll(async () => {
  api = await startApi()
})
afterAll(() => api.close())

describe('login code', () => {
  test('signs in, and stores the email in lowercase', async () => {
    const { status, body } = await api.call('POST', '/auth/codes', { email: ' Ana@Mail.com ' })
    expect(status).toBe(202)
    expect(body).toMatchObject({ expiresIn: 600, resendIn: 60 })
    const code = api.mailbox.get('ana@mail.com')
    const session = await api.call('POST', '/auth/sessions', { codeId: body.codeId, code })
    expect(session.status).toBe(200)
    const me = await api.call('GET', '/me', undefined, session.body.accessToken)
    expect(me.body).toEqual({ id: session.body.user.id, email: 'ana@mail.com' })
  })

  test('works only once, even with two attempts at the same time', async () => {
    const body = await api.requestCode('once@example.com')
    const attempts = await Promise.all([1, 2].map(() => api.call('POST', '/auth/sessions', body)))
    expect(attempts.map((a) => a.status).sort()).toEqual([200, 401])
  })

  test('is blocked after five wrong attempts', async () => {
    const { codeId, code: right } = await api.requestCode('guess@example.com')
    const wrong = right === '000000' ? '000001' : '000000'
    for (let i = 0; i < 5; i++) {
      expect((await api.call('POST', '/auth/sessions', { codeId, code: wrong })).status).toBe(401)
    }
    expect((await api.call('POST', '/auth/sessions', { codeId, code: right })).status).toBe(401)
  })

  test('expires after ten minutes, and there is a wait before the next one', async () => {
    const email = 'expires@example.com'
    const start = api.clock.now
    const ask = () => api.call('POST', '/auth/codes', { email }, undefined, '192.0.2.7')
    const first = await api.requestCode(email, '192.0.2.7')
    expect((await ask()).status).toBe(429)
    api.clock.now = plusMinutes(start, 11)
    const res = await api.call('POST', '/auth/sessions', first)
    expect(res.body.error.code).toBe('invalid_code')
    expect((await ask()).status).toBe(202)
    api.clock.now = start
  })

  test("a stranger can't block someone else's sign in", async () => {
    const email = 'victim@example.com'
    const start = api.clock.now
    for (let i = 0; i < 6; i++) {
      api.clock.now = plusMinutes(start, i * 2)
      const res = await api.call('POST', '/auth/codes', { email }, undefined, '192.0.2.66')
      expect(res.status).toBe(i < 5 ? 202 : 429)
      for (let j = 0; j < 5 && i < 5; j++) {
        await api.call('POST', '/auth/sessions', { codeId: res.body.codeId, code: '000000' })
      }
    }
    const mine = await api.requestCode(email, '192.0.2.8')
    // Codes the stranger asks for later don't cancel mine.
    await api.call('POST', '/auth/codes', { email })
    expect((await api.call('POST', '/auth/sessions', mine)).status).toBe(200)
    api.clock.now = start
  })

  test('there is a limit per email, whoever asks', async () => {
    const statuses = []
    for (let i = 0; i < 21; i++) {
      statuses.push((await api.call('POST', '/auth/codes', { email: 'flood@example.com' })).status)
    }
    expect(statuses).toEqual([...Array(20).fill(202), 429])
  })

  // The embedded Postgres can't run transactions at the same time.
  test.skipIf(!process.env.TEST_DATABASE_URL)('simultaneous requests send a single code', async () => {
    const ask = () => api.call('POST', '/auth/codes', { email: 'double@example.com' }, undefined, '192.0.2.9')
    const statuses = (await Promise.all(Array.from({ length: 8 }, ask))).map((r) => r.status)
    expect(statuses.filter((s) => s === 202)).toHaveLength(1)
  })

  test('if the email fails, says so and allows another try right away', async () => {
    let failing = true
    const other = await startApi({
      email: { sendCode: async () => { if (failing) throw new Error('offline') } },
    })
    const email = 'offline@example.com'
    expect((await other.call('POST', '/auth/codes', { email })).body.error.code).toBe('email_not_sent')
    failing = false
    expect((await other.call('POST', '/auth/codes', { email })).status).toBe(202)
    await other.close()
  })
})

describe('session', () => {
  test('access expires after 15 minutes and can be refreshed', async () => {
    const start = api.clock.now
    const ana = await api.signIn()
    api.clock.now = plusMinutes(start, 16)
    expect((await ana.call('GET', '/me')).status).toBe(401)
    const refresh = () => api.call('POST', '/auth/sessions/refresh', { refreshToken: ana.refreshToken })
    const renewed = await refresh()
    expect(renewed.status).toBe(200)
    expect((await api.call('GET', '/me', undefined, renewed.body.accessToken)).status).toBe(200)

    // If the answer got lost, retrying works and doesn't break the first answer.
    api.clock.now = plusMinutes(start, 16.5)
    const retried = await refresh()
    const works = async (token: string) => (await api.call('GET', '/me', undefined, token)).status === 200
    expect(await works(retried.body.accessToken)).toBe(true)
    expect(await works(renewed.body.accessToken)).toBe(true)

    // Reused later, it may be stolen: that session ends.
    api.clock.now = plusMinutes(start, 17.5)
    expect((await refresh()).status).toBe(401)
    expect(await works(renewed.body.accessToken)).toBe(false)
    api.clock.now = start
  })

  test('signing out invalidates both tokens at once', async () => {
    const ana = await api.signIn()
    expect((await ana.call('DELETE', '/auth/sessions/current')).status).toBe(204)
    expect((await ana.call('GET', '/me')).status).toBe(401)
    expect((await api.call('POST', '/auth/sessions/refresh', { refreshToken: ana.refreshToken })).status).toBe(401)
  })

  test('deleting the account deletes its memories', async () => {
    const ana = await api.signIn()
    await ana.call('POST', '/memories', { text: 'Something private' })
    expect((await ana.call('DELETE', '/me')).status).toBe(204)
    expect((await ana.call('GET', '/me')).status).toBe(401)
    api.clock.now = plusMinutes(api.clock.now, 2)
    const again = await api.signIn(ana.email)
    expect((await again.call('GET', '/memories')).body.total).toBe(0)
  })

  test('limits attempts by IP', async () => {
    const statuses = []
    for (let i = 0; i < 11; i++) {
      const res = await api.server.inject({
        method: 'POST',
        url: '/v1/auth/sessions',
        remoteAddress: '192.0.2.1',
        payload: { codeId: randomUUID(), code: '123456' },
      })
      statuses.push(res.statusCode)
    }
    expect(statuses).toEqual([...Array(10).fill(401), 429])
  })

  test('limits requests with a made-up token too', async () => {
    const statuses = new Set()
    for (let i = 0; i < 301; i++) {
      statuses.add((await api.call('GET', '/memories', undefined, 'made-up', '192.0.2.2')).status)
    }
    expect([...statuses]).toEqual([401, 429])
  })

  test('a forged X-Forwarded-For does not dodge the limits', async () => {
    const behindProxy = await startApi({}, { TRUSTED_PROXIES: '1' })
    const statuses = []
    for (let i = 0; i < 11; i++) {
      const res = await behindProxy.server.inject({
        method: 'POST',
        url: '/v1/auth/sessions',
        headers: { 'x-forwarded-for': `203.0.113.${i}, 192.0.2.3` },
        payload: { codeId: randomUUID(), code: '123456' },
      })
      statuses.push(res.statusCode)
    }
    expect(statuses.at(-1)).toBe(429)
    await behindProxy.close()
  })
})
