import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, inject, test } from 'vitest'
import { Flags } from '../src/application/flags.ts'
import { readConfig } from '../src/config.ts'
import { plusMinutes, startApi, type Api } from './helpers.ts'

let api: Api
beforeEach(async () => {
  api = await startApi()
})
afterEach(async () => {
  await api.flags.set('emailVerification', null)
  await api.close()
})

const newEmail = () => `${randomUUID()}@example.com`
const enter = (email: string) => api.call('POST', '/auth/sessions/without-code', { email })
const me = async (session: { body: { accessToken: string } }) =>
  (await api.call('GET', '/me', undefined, session.body.accessToken)).status

describe('the flags', () => {
  test('are public, start with their default and can be changed', async () => {
    const read = () => api.call('GET', '/flags')
    expect(await read()).toEqual({ status: 200, body: { flags: { agent: false, assistedSave: false, companySimulator: false, documents: false, companies: false, households: false, factReading: false, emailVerification: true, photos: true, mentionedDates: true, series: false, suggestions: false, serverNotifications: false } } })
    await api.flags.set('emailVerification', false)
    expect((await read()).body.flags).toEqual({ agent: false, assistedSave: false, companySimulator: false, documents: false, companies: false, households: false, factReading: false, emailVerification: false, photos: true, mentionedDates: true, series: false, suggestions: false, serverNotifications: false })
    await api.flags.set('emailVerification', null)
    expect((await read()).body.flags).toEqual({ agent: false, assistedSave: false, companySimulator: false, documents: false, companies: false, households: false, factReading: false, emailVerification: true, photos: true, mentionedDates: true, series: false, suggestions: false, serverNotifications: false })
  })

  test('a change made by another server is noticed soon', async () => {
    const other = await startApi()
    expect(await api.flags.isOn('emailVerification')).toBe(true)
    await other.flags.set('emailVerification', false)
    api.clock.now = plusMinutes(api.clock.now, 1)
    expect(await api.flags.isOn('emailVerification')).toBe(false)
    await other.close()
  })

  test('keep the last known value if the database fails, and the default if there is none', async () => {
    let now = new Date()
    let broken = true
    const changed = async () => {
      if (broken) throw new Error('down')
      return new Map([['emailVerification', false], ['removedLongAgo', true]])
    }
    const flags = new Flags({ changed, set: async () => {}, reset: async () => {} }, { info() {}, error() {} }, () => now)
    expect(await flags.isOn('emailVerification')).toBe(true)
    broken = false
    now = plusMinutes(now, 1)
    expect(await flags.isOn('emailVerification')).toBe(false)
    broken = true
    now = plusMinutes(now, 1)
    expect(await flags.isOn('emailVerification')).toBe(false)
  })

  test('are changed from the terminal', async () => {
    let variable = ''
    const run = (...args: string[]) =>
      promisify(execFile)(process.execPath, ['--import', 'tsx', 'src/flags.ts', ...args], {
        env: { ...process.env, DATABASE_URL: inject('databaseUrl'), FLAG_EMAIL_VERIFICATION: variable },
      })
    expect((await run('off', 'emailVerification')).stdout).toMatch(/^off {2}emailVerification\n/)
    expect((await enter(newEmail())).status).toBe(200)
    expect((await run('reset', 'emailVerification')).stdout).toMatch(/^on {3}emailVerification \(default\)\n/)
    await expect(run('off', 'nope')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('emailVerification') })
    variable = 'off'
    expect((await run()).stdout).toMatch(/^off {2}emailVerification \(set by FLAG_EMAIL_VERIFICATION\)\n/)
    await expect(run('on', 'emailVerification')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('wins') })
  })
})

describe('a flag set by the environment', () => {
  test('wins over the database', async () => {
    const off = await startApi({}, { FLAG_EMAIL_VERIFICATION: 'off' })
    await off.flags.set('emailVerification', true)
    expect((await off.call('GET', '/flags')).body.flags).toMatchObject({ emailVerification: false })
    expect((await off.call('POST', '/auth/sessions/without-code', { email: newEmail() })).status).toBe(200)
    await off.close()

    const on = await startApi({}, { FLAG_EMAIL_VERIFICATION: ' ON ' })
    await on.flags.set('emailVerification', false)
    expect(await on.flags.isOn('emailVerification')).toBe(true)
    await on.close()
  })

  test('is ignored when empty, and refused when it is wrong', () => {
    const read = (env: Record<string, string>) => readConfig({ DATABASE_URL: 'x', CODE_SECRET: 'x'.repeat(32), ...env }).flags
    expect(read({ FLAG_EMAIL_VERIFICATION: '' })).toEqual({})
    expect(() => read({ FLAG_EMAIL_VERIFICATION: 'maybe' })).toThrow('on or off')
    expect(() => read({ FLAG_EMAIL_VERIFICATON: 'off' })).toThrow('FLAG_EMAIL_VERIFICATON is not a flag')
  })
})

describe('signing in without a code', () => {
  test('is refused while the flag is on', async () => {
    const email = newEmail()
    const { status, body } = await enter(email)
    expect([status, body.error.code]).toEqual([403, 'code_required'])
  })

  test('opens the same account each time while it is off', async () => {
    await api.flags.set('emailVerification', false)
    const email = newEmail()
    const first = await enter(email)
    const second = await enter(` ${email.toUpperCase()} `)
    expect([first.status, second.status]).toEqual([200, 200])
    expect(second.body.user).toEqual(first.body.user)
    expect(await me(second)).toBe(200)
    expect((await enter('not an email')).status).toBe(400)
  })

  test('never opens an account whose email was verified', async () => {
    const ana = await api.signIn()
    await api.flags.set('emailVerification', false)
    const { status, body } = await enter(ana.email)
    expect([status, body.error.code]).toEqual([403, 'code_required'])
  })

  test('verifying the email closes the sessions opened without a code, only the first time', async () => {
    await api.flags.set('emailVerification', false)
    const email = newEmail()
    const stranger = await enter(email)
    const owner = await api.signIn(email)
    expect(owner.user).toEqual(stranger.body.user)
    expect(await me(stranger)).toBe(401)
    const refresh = { refreshToken: stranger.body.refreshToken }
    expect((await api.call('POST', '/auth/sessions/refresh', refresh)).status).toBe(401)
    expect((await enter(email)).status).toBe(403)
    await api.signIn(email)
    expect((await owner.call('GET', '/me')).status).toBe(200)
  })

  test('is limited by IP', async () => {
    const statuses = []
    for (let i = 0; i < 11; i++) {
      statuses.push((await api.call('POST', '/auth/sessions/without-code', { email: newEmail() }, undefined, '192.0.2.50')).status)
    }
    expect(statuses).toEqual([...Array(10).fill(403), 429])
  })
})

test('a production server can start without email, and then no code can be sent', async () => {
  const env = { APP_ENV: 'production', EMAIL: 'none', EMBEDDINGS: 'voyage', VOYAGE_API_KEY: 'key' }
  const required = { DATABASE_URL: 'x', CODE_SECRET: 'x'.repeat(32) }
  expect(readConfig({ ...required, ...env }).EMAIL).toBe('none')
  expect(() => readConfig({ ...required, ...env, EMAIL: 'console' })).toThrow('EMAIL')
  const other = await startApi({ email: undefined }, env)
  expect((await other.call('POST', '/auth/codes', { email: newEmail() })).body.error.code).toBe('email_not_sent')
  await other.close()
})
