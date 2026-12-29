import { afterEach, describe, expect, test } from 'vitest'
import type { EmbeddingGenerator } from '../src/application/ports.ts'
import { plusMinutes, startApi, type Api } from './helpers.ts'

let api: Api
afterEach(() => api.close())

const texts = (body: { results: { memory: { text: string } }[] }) => body.results.map((r) => r.memory.text)

/** Stands in for a real model: groups by topic, not by words. */
function byTopic(model = 'topics'): EmbeddingGenerator & { down: boolean } {
  const topics = [/ladder|climb/i, /key|unlock/i]
  return {
    model,
    minSimilarity: 0.5,
    minShareOfBest: 0,
    down: false,
    async generate(list) {
      if (this.down) throw new Error('provider down')
      return list.map((t) => {
        const v = new Array<number>(1024).fill(0)
        const topic = topics.findIndex((r) => r.test(t))
        v[topic === -1 ? 1023 : topic] = 1
        return v
      })
    },
  }
}

test('the main journey: save, then find by asking', async () => {
  api = await startApi()
  const ana = await api.signIn()
  const text = 'I lent my ladder to Carlos on Sunday'
  await ana.call('POST', '/memories', { text, person: 'Carlos' })
  await ana.call('POST', '/memories', { text: 'Left a spare set of keys in the blue box' })
  await api.indexer.drain()

  const { body } = await ana.call('POST', '/search', { query: 'Who did I lend my ladder to?' })
  expect(body.mode).toBe('meaning')
  expect(texts(body)).toEqual([text])
  expect(body.results[0].highlights).toEqual([{ start: 20, end: 26 }])
  const nothing = await ana.call('POST', '/search', { query: 'When does my passport expire?' })
  expect(nothing.body.results).toEqual([])
})

test('finds by meaning even when no word matches', async () => {
  api = await startApi({ embeddings: byTopic() })
  const ana = await api.signIn()
  const { body: created } = await ana.call('POST', '/memories', { text: 'Lent the ladder' })
  await api.indexer.drain()
  expect((await ana.call('GET', `/memories/${created.id}`)).body.indexed).toBe(true)
  const { body } = await ana.call('POST', '/search', { query: 'something to climb' })
  expect(texts(body)).toEqual(['Lent the ladder'])
})

test('if the provider fails, saving works, keywords still find it, and indexing is retried', async () => {
  const embeddings = byTopic()
  embeddings.down = true
  api = await startApi({ embeddings })
  const ana = await api.signIn()
  expect((await ana.call('POST', '/memories', { text: 'Lent the ladder' })).status).toBe(201)
  await api.indexer.drain()

  const find = async (query: string) => (await ana.call('POST', '/search', { query })).body
  const meanwhile = await find('ladders')
  expect(meanwhile.mode).toBe('keywords')
  expect(texts(meanwhile)).toEqual(['Lent the ladder'])

  embeddings.down = false
  api.clock.now = plusMinutes(api.clock.now, 10)
  await api.indexer.drain()
  expect(texts(await find('climb'))).toEqual(['Lent the ladder'])
})

test("one memory the provider rejects doesn't hold back the others", async () => {
  const embeddings = byTopic()
  const { generate } = embeddings
  let down = true
  embeddings.generate = async function (list, kind) {
    if (down || list.some((t) => t.includes('poison'))) throw new Error('rejected')
    return generate.call(this, list, kind)
  }
  api = await startApi({ embeddings })
  const ana = await api.signIn()
  await ana.call('POST', '/memories', { text: 'poison' })
  for (let i = 0; i < 10; i++) await ana.call('POST', '/memories', { text: `Lent the ladder ${i}` })
  await api.indexer.drain()
  down = false
  for (let i = 0; i < 400; i++) {
    api.clock.now = plusMinutes(api.clock.now, 1)
    await api.indexer.drain()
  }
  const { body: session } = await api.call('POST', '/auth/sessions/refresh', { refreshToken: ana.refreshToken })
  const { body } = await api.call('GET', '/memories', undefined, session.accessToken)
  const missing = body.items.filter((m: { indexed: boolean }) => !m.indexed)
  expect(missing.map((m: { text: string }) => m.text)).toEqual(['poison'])
})

test('after editing the text, it is no longer found by its old meaning', async () => {
  api = await startApi({ embeddings: byTopic() })
  const ana = await api.signIn()
  const { body } = await ana.call('POST', '/memories', { text: 'Lent the ladder' })
  await api.indexer.drain()
  const edited = await ana.call('PATCH', `/memories/${body.id}`, {
    text: 'Lost the keys',
    updatedAt: body.updatedAt,
  })
  expect(edited.body.indexed).toBe(false)
  await api.indexer.drain()
  const find = async (query: string) => texts((await ana.call('POST', '/search', { query })).body)
  expect(await find('climb')).toEqual([])
  expect(await find('unlock')).toEqual(['Lost the keys'])
})

test('after switching models, existing memories are indexed again', async () => {
  api = await startApi({ embeddings: byTopic('old') })
  const { refreshToken, call } = await api.signIn()
  await call('POST', '/memories', { text: 'Lent the ladder' })
  await api.indexer.drain()
  await api.close()

  api = await startApi({ embeddings: byTopic('new') })
  api.clock.now = plusMinutes(api.clock.now, 10)
  const { body: session } = await api.call('POST', '/auth/sessions/refresh', { refreshToken })
  const find = async () =>
    texts((await api.call('POST', '/search', { query: 'climb' }, session.accessToken)).body)
  expect(await find()).toEqual([])
  await api.indexer.drain()
  expect(await find()).toEqual(['Lent the ladder'])
})

test('keyword search can work in Spanish', async () => {
  const embeddings = byTopic()
  embeddings.down = true
  api = await startApi({ embeddings }, { SEARCH_LANGUAGE: 'spanish' })
  const ana = await api.signIn()
  await ana.call('POST', '/memories', { text: 'Le presté mi escalera a Carlos' })
  const { body } = await ana.call('POST', '/search', { query: '¿a quién le presto las escaleras?' })
  expect(texts(body)).toEqual(['Le presté mi escalera a Carlos'])
})

describe('only what has to do with the question', () => {
  /** Each text has the similarity it says with any question: "0.7 ladder". */
  function bySimilarity(minShareOfBest = 0.8): EmbeddingGenerator & { down: boolean } {
    return {
      model: 'similarity',
      minSimilarity: 0.38,
      minShareOfBest,
      down: false,
      async generate(list, kind) {
        if (this.down) throw new Error('Voyage responded 429')
        return list.map((text) => {
          const similarity = kind === 'query' ? 1 : Number.parseFloat(text)
          return [similarity, Math.sqrt(1 - similarity ** 2), ...new Array<number>(1022).fill(0)]
        })
      },
    }
  }
  async function withNotes(embeddings: EmbeddingGenerator, ...notes: string[]) {
    api = await startApi({ embeddings })
    const ana = await api.signIn()
    for (const text of notes) await ana.call('POST', '/memories', { text, language: 'en' })
    await api.indexer.drain()
    const find = async (query: string) => texts((await ana.call('POST', '/search', { query })).body)
    return { ana, find }
  }

  test('close to the best one, and never below the minimum', async () => {
    const { find } = await withNotes(bySimilarity(), '0.7 one', '0.57 two', '0.55 three', '0.39 four')
    expect(await find('xyz')).toEqual(['0.7 one', '0.57 two'])
  })

  test('a weak best one is not enough, and without a share only the minimum counts', async () => {
    const weak = await withNotes(bySimilarity(), '0.37 one', '0.36 two')
    expect(await weak.find('xyz')).toEqual([])
    await api.close()
    const local = await withNotes(bySimilarity(0), '0.9 one', '0.4 two', '0.37 three')
    expect(await local.find('xyz')).toEqual(['0.9 one', '0.4 two'])
  })

  test('sharing one word is not enough; having all of them is', async () => {
    const { find } = await withNotes(bySimilarity(), '0.1 lent the ladder to Carlos', '0.1 Carlos likes coffee', '0.1 the ladder is broken')
    expect(await find('Did Carlos get the ladder?')).toEqual([])
    expect(await find('the ladder of Carlos')).toEqual(['0.1 lent the ladder to Carlos'])
  })

  test('a memory just saved is found by some of its words until it has a vector', async () => {
    const embeddings = bySimilarity()
    const { ana, find } = await withNotes(embeddings, '0.1 the ladder is broken')
    const { generate } = embeddings
    embeddings.generate = async function (list, kind) {
      if (kind === 'document') throw new Error('Voyage responded 429')
      return generate.call(this, list, kind)
    }
    await ana.call('POST', '/memories', { text: '0.1 lent the ladder to Beto', language: 'en' })
    expect(await find('who has the ladder of the garage?')).toEqual(['0.1 lent the ladder to Beto'])
  })

  test('when the provider is down, those with the most words, and not all that share one', async () => {
    const embeddings = bySimilarity()
    const { find } = await withNotes(embeddings, '0.1 lent the ladder to Carlos', '0.1 Carlos likes coffee', '0.1 the ladder is broken')
    embeddings.down = true
    expect(await find('When did Carlos take the ladder?')).toEqual(['0.1 lent the ladder to Carlos'])
    expect((await find('ladder')).sort()).toEqual(['0.1 lent the ladder to Carlos', '0.1 the ladder is broken'])
    expect(await find('bicycle')).toEqual([])
  })
})

test('symbols in the query do not break the search', async () => {
  api = await startApi()
  const ana = await api.signIn()
  await ana.call('POST', '/memories', { text: 'Bought bread & cheese' })
  for (const query of ["'", '&|!()', '???', 'bread & | cheese', "o'reilly:*", 'http://a.com/?x=1&y=2']) {
    expect((await ana.call('POST', '/search', { query })).status, query).toBe(200)
  }
})

describe('each memory is read in its own language', () => {
  /** Only keywords: the model is down. */
  async function keywordsOnly(env: Record<string, string> = {}) {
    const embeddings = byTopic()
    embeddings.down = true
    api = await startApi({ embeddings }, env)
    return api.signIn()
  }

  test('Spanish finds other forms of a word, and common words match nothing', async () => {
    const ana = await keywordsOnly()
    await ana.call('POST', '/memories', { text: 'Dejé las llaves en el cajón', language: 'es' })
    await ana.call('POST', '/memories', { text: 'Le presté la escalera a Carlos', language: 'es' })
    const { body } = await ana.call('POST', '/search', { query: '¿Dónde está la llave?' })
    expect(texts(body)).toEqual(['Dejé las llaves en el cajón'])
  })

  test('one account can have memories in several languages', async () => {
    const ana = await keywordsOnly()
    await ana.call('POST', '/memories', { text: 'Le presté mi escalera a Carlos', language: 'es' })
    await ana.call('POST', '/memories', { text: 'Left the keys in the blue box', language: 'en' })
    const find = async (query: string) => texts((await ana.call('POST', '/search', { query })).body)
    expect(await find('escaleras')).toEqual(['Le presté mi escalera a Carlos'])
    expect(await find('key')).toEqual(['Left the keys in the blue box'])
  })

  test('without a language, the default of the server is used', async () => {
    const ana = await keywordsOnly({ SEARCH_LANGUAGE: 'spanish' })
    const { body: created } = await ana.call('POST', '/memories', { text: 'Dejé las llaves en el cajón' })
    expect(created.language).toBeNull()
    const { body } = await ana.call('POST', '/search', { query: 'llave' })
    expect(texts(body)).toEqual(['Dejé las llaves en el cajón'])
  })

  test('a language without its own rules is still found word by word', async () => {
    const ana = await keywordsOnly()
    await ana.call('POST', '/memories', { text: 'Klucze są w szufladzie', language: 'pl' })
    expect(texts((await ana.call('POST', '/search', { query: 'klucze' })).body)).toEqual(['Klucze są w szufladzie'])
  })

  test('editing the text can change the language', async () => {
    const ana = await keywordsOnly()
    const { body: created } = await ana.call('POST', '/memories', { text: 'Left the keys in the drawer', language: 'en' })
    expect(created.language).toBe('en')
    const { body: edited } = await ana.call('PATCH', `/memories/${created.id}`, {
      text: 'Dejé las llaves en el cajón',
      language: 'ES',
      updatedAt: created.updatedAt,
    })
    expect(edited.language).toBe('es')
    expect(texts((await ana.call('POST', '/search', { query: 'llave' })).body)).toEqual(['Dejé las llaves en el cajón'])
  })

  test('explains a language that is not a code', async () => {
    const ana = await keywordsOnly()
    const { status, body } = await ana.call('POST', '/memories', { text: 'Hola', language: 'español' })
    expect(status).toBe(400)
    expect(body.error.fields).toEqual({ language: 'Use a language code, like es or en.' })
  })
})
