import { afterAll, beforeAll, expect, test } from 'vitest'
import { startApi, type Api } from './helpers.ts'

let api: Api
beforeAll(async () => {
  api = await startApi({}, { WEB_ORIGINS: 'http://localhost:8081' })
})
afterAll(() => api.close())

test('reports its health', async () => {
  expect(await api.call('GET', '/health')).toEqual({ status: 200, body: { status: 'ok' } })
})

test('documents every route', async () => {
  const res = await api.server.inject('/docs/json')
  expect(res.statusCode).toBe(200)
  expect(Object.keys(res.json().paths)).toEqual(
    expect.arrayContaining(['/v1/auth/codes', '/v1/memories', '/v1/memories/{id}', '/v1/search']),
  )
})

test('only the allowed web origins get CORS access', async () => {
  const origin = async (value: string) =>
    (await api.server.inject({ url: '/v1/health', headers: { origin: value } })).headers['access-control-allow-origin']
  expect(await origin('http://localhost:8081')).toBe('http://localhost:8081')
  expect(await origin('https://evil.example')).toBeUndefined()
})

test('the web can use every method of the API, such as PUT for the photos', async () => {
  const res = await api.server.inject({
    method: 'OPTIONS',
    url: '/v1/memories/a/photos/b',
    headers: {
      origin: 'http://localhost:8081',
      'access-control-request-method': 'PUT',
      'access-control-request-headers': 'authorization,content-type',
    },
  })
  expect(String(res.headers['access-control-allow-methods']).split(', ')).toEqual(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
  expect(res.headers['access-control-allow-headers']).toBe('authorization,content-type')
})

test('errors always have the same shape', async () => {
  const missing = await api.call('GET', '/nope')
  expect(missing).toEqual({ status: 404, body: { error: { code: 'not_found', message: "This route doesn't exist." } } })
  const broken = await api.server.inject({
    method: 'POST',
    url: '/v1/auth/codes',
    headers: { 'content-type': 'application/json' },
    payload: '{broken',
  })
  expect(broken.statusCode).toBe(400)
  expect(broken.json().error.code).toBe('invalid_input')
})
