import { createServer } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { afterEach, describe, expect, test } from 'vitest'
import { S3PhotoStorage } from '../src/adapters/storage/s3.ts'
import { MAX_PHOTO_BYTES } from '../src/domain/photo.ts'
import { plusMinutes, startApi, type Api } from './helpers.ts'

let api: Api
afterEach(async () => {
  await api.flags.set('photos', null)
  await api.close()
})

const jpeg = (size = 2000) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(size)])
const png = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(100)])
const webp = () => Buffer.concat([Buffer.from('RIFF'), randomBytes(4), Buffer.from('WEBP'), randomBytes(100)])

async function withMemory(env: Record<string, string> = {}) {
  api = await startApi({}, env)
  const ana = await api.signIn()
  const { body: memory } = await ana.call('POST', '/memories', { text: 'The blue box, on the top shelf' })
  return { ana, memory: memory as { id: string; updatedAt: string } }
}

describe('adding a photo', () => {
  test('keeps it with its memory, wherever the memory appears', async () => {
    const { ana, memory } = await withMemory()
    const id = randomUUID()
    const added = await ana.upload(memory.id, id, jpeg())
    expect(added.status).toBe(201)
    expect(added.body).toEqual({ id, url: expect.stringMatching(/^https:\/\/photos\.test\//) })
    expect(api.storage.files.size).toBe(1)
    expect([...api.storage.files.values()][0]!.contentType).toBe('image/jpeg')

    const photos = [{ id, url: added.body.url }]
    expect((await ana.call('GET', `/memories/${memory.id}`)).body.photos).toEqual(photos)
    expect((await ana.call('GET', '/memories')).body.items[0].photos).toEqual(photos)
    expect((await ana.call('POST', '/search', { query: 'blue box' })).body.results[0].memory.photos).toEqual(photos)
    // A photo is not a change of the memory: an edit made elsewhere still works.
    expect((await ana.call('PATCH', `/memories/${memory.id}`, { text: 'Top shelf', updatedAt: memory.updatedAt })).status).toBe(200)
  })

  test('trying again gives back the same one, without another file', async () => {
    const { ana, memory } = await withMemory()
    const id = randomUUID()
    const first = await ana.upload(memory.id, id, jpeg())
    const again = await ana.upload(memory.id, id.toUpperCase(), jpeg())
    expect([first.status, again.status]).toEqual([201, 200])
    expect(again.body).toEqual(first.body)
    expect(api.storage.files.size).toBe(1)
  })

  test('accepts JPEG, PNG and WebP, by what the file is', async () => {
    const { ana, memory } = await withMemory()
    for (const [bytes, type] of [[png(), 'image/png'], [webp(), 'image/webp'], [jpeg(), 'image/png']] as const) {
      expect((await ana.upload(memory.id, randomUUID(), bytes, type)).status).toBe(201)
    }
    expect([...api.storage.files.values()].map((file) => file.contentType)).toEqual(['image/png', 'image/webp', 'image/jpeg'])
  })

  test('refuses what is not a photo, and what is too big', async () => {
    const { ana, memory } = await withMemory()
    const refused = async (bytes: Buffer, type: string) => (await ana.upload(memory.id, randomUUID(), bytes, type)).body.error.code
    expect(await refused(Buffer.from('<svg onload=alert(1)>'), 'image/svg+xml')).toBe('invalid_photo')
    expect(await refused(Buffer.from('{"a":1}'), 'application/json')).toBe('invalid_photo')
    expect(await refused(Buffer.alloc(0), 'image/jpeg')).toBe('invalid_photo')
    expect(await refused(Buffer.from('hello'), 'text/plain')).toBe('invalid_photo')
    expect(await refused(jpeg(MAX_PHOTO_BYTES), 'image/jpeg')).toBe('too_large')
    expect(api.storage.files.size).toBe(0)
  })

  test('up to four for each memory', async () => {
    const { ana, memory } = await withMemory()
    const statuses = []
    for (let i = 0; i < 5; i++) statuses.push((await ana.upload(memory.id, randomUUID(), jpeg())).status)
    expect(statuses).toEqual([201, 201, 201, 201, 409])
    expect(api.storage.files.size).toBe(4)
  })

  test('says so when the storage fails, and saves nothing', async () => {
    const { ana, memory } = await withMemory()
    api.storage.failing = true
    const { status, body } = await ana.upload(memory.id, randomUUID(), jpeg())
    expect([status, body.error.code]).toEqual([502, 'storage_failed'])
    expect((await ana.call('GET', `/memories/${memory.id}`)).body.photos).toEqual([])
  })

  test('needs the token', async () => {
    const { memory } = await withMemory()
    const res = await api.server.inject({
      method: 'PUT',
      url: `/v1/memories/${memory.id}/photos/${randomUUID()}`,
      headers: { 'content-type': 'image/jpeg' },
      payload: jpeg(),
    })
    expect(res.statusCode).toBe(401)
  })
})

test("nobody can add to, see or remove another person's photos", async () => {
  const { ana, memory } = await withMemory()
  const luis = await api.signIn()
  const id = randomUUID()
  expect((await luis.upload(memory.id, randomUUID(), jpeg())).status).toBe(404)
  await ana.upload(memory.id, id, jpeg())
  const file = [...api.storage.files.values()][0]!.bytes
  // The same id, from someone else, does not touch the first photo.
  const { body: his } = await luis.call('POST', '/memories', { text: 'Mine' })
  expect((await luis.upload(his.id, id, jpeg())).status).toBe(409)
  expect((await luis.call('DELETE', `/memories/${memory.id}/photos/${id}`)).status).toBe(404)
  expect([...api.storage.files.values()].map((f) => f.bytes)).toEqual([file])
})

describe('removing', () => {
  test('a photo deletes its file', async () => {
    const { ana, memory } = await withMemory()
    const id = randomUUID()
    await ana.upload(memory.id, id, jpeg())
    await ana.upload(memory.id, randomUUID(), jpeg())
    expect((await ana.call('DELETE', `/memories/${memory.id}/photos/${id}`)).status).toBe(204)
    expect((await ana.call('DELETE', `/memories/${memory.id}/photos/${id}`)).status).toBe(404)
    await api.cleaner.drain()
    expect(api.storage.files.size).toBe(1)
    expect((await ana.call('GET', `/memories/${memory.id}`)).body.photos).toHaveLength(1)
  })

  test('a memory, or the whole account, deletes the files of its photos', async () => {
    const { ana, memory } = await withMemory()
    const { body: other } = await ana.call('POST', '/memories', { text: 'Another one' })
    await ana.upload(memory.id, randomUUID(), jpeg())
    await ana.upload(other.id, randomUUID(), jpeg())
    await ana.call('DELETE', `/memories/${memory.id}`)
    await api.cleaner.drain()
    expect(api.storage.files.size).toBe(1)
    await ana.call('DELETE', '/me')
    await api.cleaner.drain()
    expect(api.storage.files.size).toBe(0)
  })

  test('tries again later if the storage is down', async () => {
    const { ana, memory } = await withMemory()
    const id = randomUUID()
    await ana.upload(memory.id, id, jpeg())
    api.storage.failing = true
    await ana.call('DELETE', `/memories/${memory.id}/photos/${id}`)
    await api.cleaner.drain()
    expect(api.storage.files.size).toBe(1)
    api.storage.failing = false
    api.clock.now = plusMinutes(api.clock.now, 10)
    await api.cleaner.drain()
    expect(api.storage.files.size).toBe(0)
  })
})

describe('the photos flag', () => {
  test('turned off, stops new photos but keeps showing the old ones', async () => {
    const { ana, memory } = await withMemory()
    await ana.upload(memory.id, randomUUID(), jpeg())
    await api.flags.set('photos', false)
    expect((await api.call('GET', '/flags')).body.flags.photos).toBe(false)
    const { status, body } = await ana.upload(memory.id, randomUUID(), jpeg())
    expect([status, body.error.code]).toEqual([403, 'feature_off'])
    expect((await ana.call('GET', `/memories/${memory.id}`)).body.photos).toHaveLength(1)
  })

  test('is always off on a server without photo storage', async () => {
    api = await startApi({ photoStorage: null })
    await api.flags.set('photos', true)
    expect((await api.call('GET', '/flags')).body.flags.photos).toBe(false)
    const ana = await api.signIn()
    const { body: memory } = await ana.call('POST', '/memories', { text: 'x' })
    expect((await ana.upload(memory.id, randomUUID(), jpeg())).body.error.code).toBe('feature_off')
  })
})

describe('the S3 storage', () => {
  const s3 = (endpoint: string) =>
    new S3PhotoStorage({ endpoint, bucket: 'recuerda', accessKeyId: 'key', secretAccessKey: 'secret', region: 'auto' })

  test('sends the file and deletes it', async () => {
    const seen: { method: string; url: string; type: string | undefined; size: number }[] = []
    const server = createServer((req, res) => {
      let size = 0
      req.on('data', (chunk: Buffer) => (size += chunk.length))
      req.on('end', () => {
        seen.push({ method: req.method!, url: req.url!.split('?')[0]!, type: req.headers['content-type'], size })
        res.writeHead(req.method === 'DELETE' ? 204 : 200).end()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    api = await startApi()
    try {
      const storage = s3(`http://127.0.0.1:${port}`)
      await storage.put('user/photo', jpeg(10), 'image/jpeg')
      await storage.delete('user/photo')
    } finally {
      server.close()
    }
    expect(seen).toEqual([
      { method: 'PUT', url: '/recuerda/user/photo', type: 'image/jpeg', size: 14 },
      { method: 'DELETE', url: '/recuerda/user/photo', type: undefined, size: 0 },
    ])
  })

  test('gives the same URL during each hour, valid for long enough', async () => {
    api = await startApi()
    const storage = s3('https://account.r2.cloudflarestorage.com')
    const at = (time: string) => storage.url('user/photo', new Date(time))
    const url = await at('2026-12-27T10:05:00Z')
    expect(await at('2026-12-27T10:55:00Z')).toBe(url)
    expect(await at('2026-12-27T11:05:00Z')).not.toBe(url)
    const query = new URL(url)
    expect(query.pathname).toBe('/recuerda/user/photo')
    expect(query.searchParams.get('X-Amz-Date')).toBe('20261227T100000Z')
    expect(query.searchParams.get('X-Amz-Expires')).toBe('7200')
  })
})
