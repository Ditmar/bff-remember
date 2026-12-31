import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { pino } from 'pino'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { LibPhoneNumbers } from '../src/adapters/phones/libphonenumber.ts'
import { RuleClassifier } from '../src/adapters/intents/rules.ts'
import { Intents } from '../src/application/intents.ts'
import type { IntentClassifier } from '../src/application/ports.ts'
import { Suggester } from '../src/application/suggestions.ts'
import { createMemory } from '../src/domain/memory.ts'
import { uuidV5 } from '../src/domain/suggestions.ts'
import { startApi, type Api } from './helpers.ts'

const ON = { FLAG_SUGGESTIONS: 'on' }
const NOTE = 'número de Charly 75732654'

/** The rules, counting how many times they are asked. */
function countedRules() {
  const rules = new RuleClassifier()
  const asked: string[] = []
  const classify: IntentClassifier['classify'] = (text, language) => {
    asked.push(text)
    return rules.classify(text, language)
  }
  return { asked, classifier: { version: rules.version, classify } }
}

/** The examples of docs/recuerda/ejemplos, that were written before the API. */
const example = (name: string) => JSON.parse(readFileSync(new URL(`fixtures/suggestions/${name}.json`, import.meta.url), 'utf8'))
/** What the app sends to get the answer of an example. */
const requestOf = ({ id, text, language }: Record<string, unknown>) => ({ id, text, language, person: null, place: null, item: null, task: null })

let on: Api
let off: Api
const whenOn = countedRules()
const whenOff = countedRules()
beforeAll(async () => {
  on = await startApi({ classifier: whenOn.classifier }, ON)
  off = await startApi({ classifier: whenOff.classifier })
  on.clock.now = off.clock.now = new Date('2026-12-28T14:00:00.000Z')
})
afterAll(async () => {
  await on.close()
  await off.close()
})

/** Saves it and deletes it, so the next test can use the same identifier. */
async function answerTo(api: Api, body: object) {
  const ana = await api.signIn()
  const answer = await ana.call('POST', '/memories', body)
  if (answer.body.id) await ana.call('DELETE', `/memories/${answer.body.id}`)
  return answer
}

describe('the answer is the one of the contract', () => {
  test('a contact, with the region of the phone', async () => {
    expect(await answerTo(on, example('peticion-crear-region'))).toEqual({ status: 201, body: example('respuesta-contacto') })
  })
  test.each([
    ['a contact, without a region', 'respuesta-contacto-sin-region'],
    ['a normal note', 'respuesta-nota'],
    ['a language that the rules do not read', 'respuesta-abstencion'],
    ['a list, with its items to confirm', 'respuesta-lista'],
  ])('%s', async (_, name) => {
    expect(await answerTo(on, requestOf(example(name)))).toEqual({ status: 201, body: example(name) })
  })
  test('with the flag off, it is the one of always and nothing is classified', async () => {
    const { status, body } = await answerTo(off, example('peticion-crear-region'))
    expect(status).toBe(201)
    // As text, to compare the order of the fields too.
    expect(JSON.stringify(body)).toBe(JSON.stringify(example('respuesta-actual')))
    expect(whenOff.asked).toEqual([])
  })
})

const contact = async (text: string, language: string, region?: unknown) => {
  const { status, body } = await answerTo(on, { text, language, ...(region !== undefined && { region }) })
  expect(status).toBe(201)
  return body.suggestions.actions.map(({ data }: { data: object }) => data)
}

describe('a contact', () => {
  test.each([
    ['es', NOTE],
    ['en', "Charly's number is 75732654"],
    ['es', 'número de Charly 75 73 26 54'],
    ['en', "Charly's number is 75 73 26 54"],
    ['es', 'número de Charly 757-32-654'],
    ['es', 'número de Charly siete cinco siete tres dos seis cinco cuatro'],
  ])('%s: %s', async (language, text) => {
    const data = { name: 'Charly', phone: '75732654' }
    expect(await contact(text, language, 'BO')).toEqual([{ ...data, phoneE164: '+59175732654' }])
    expect(await contact(text, language)).toEqual([{ ...data, phoneE164: null }])
  })
  test('keeps the zeros, and the country only comes from "+" or from the region', async () => {
    expect(await contact('número de Charly 02 244 1070', 'es', 'BO')).toEqual([{ name: 'Charly', phone: '022441070', phoneE164: '+59122441070' }])
    expect(await contact('número de Charly +591 75 73 26 54', 'es')).toEqual([{ name: 'Charly', phone: '59175732654', phoneE164: '+59175732654' }])
    expect(await contact(NOTE, 'es', 'US')).toEqual([{ name: 'Charly', phone: '75732654', phoneE164: null }])
  })
  test.each([null, '', 'ZZ', 'es-BO', '591', 'toString', '__proto__', 'x'.repeat(5000), 591, true, {}, ['BO']])(
    'is saved with the region %j, as if there was none',
    async (region) => {
      expect(await contact(NOTE, 'es', region)).toEqual([{ name: 'Charly', phone: '75732654', phoneE164: null }])
      expect((await answerTo(off, { text: NOTE, language: 'es', region })).status).toBe(201)
    },
  )
  test('is read whatever the case of the region', async () => {
    expect(await contact(NOTE, 'es', ' bo ')).toMatchObject([{ phoneE164: '+59175732654' }])
  })
})

test.each([
  ['es', 'Factura de Charly 75732654', 'GENERAL_MEMORY'],
  ['es', 'Reserva 75732654 a nombre de Charly', 'GENERAL_MEMORY'],
  ['es', 'Ya no uso el número de Charly 75732654', 'GENERAL_MEMORY'],
  ['es', 'cuál es el número de Charly', 'GENERAL_MEMORY'],
  ['es', 'Wifi de Charly 75732654', 'GENERAL_MEMORY'],
  ['es', 'Charly 75732654 o 76543210', null],
  ['en', "Charly's invoice 75732654", 'GENERAL_MEMORY'],
  ['en', 'Booking 75732654 under the name of Charly', 'GENERAL_MEMORY'],
  ['en', "I don't use Charly's number 75732654 anymore", 'GENERAL_MEMORY'],
  ['en', "what is Charly's number 75732654", 'GENERAL_MEMORY'],
  ['en', 'Charly pwd 75732654', 'GENERAL_MEMORY'],
  ['en', 'Charly 75732654 or 76543210', null],
])('nothing is proposed: %s: %s', async (language, text, intent) => {
  const { body } = await answerTo(on, { text, language, region: 'BO' })
  expect(body.suggestions).toEqual({ intent, score: null, entities: [], actions: [] })
})

describe('retries and other answers', () => {
  test('a retry gets the same proposal, also in parallel and from another server', async () => {
    const ana = await on.signIn()
    const body = { id: randomUUID().toUpperCase(), text: NOTE, language: 'es', region: 'BO' }
    const sent = await Promise.all([1, 2, 3].map(() => ana.call('POST', '/memories', body)))
    sent.push(await ana.call('POST', '/memories', body))
    expect(sent.map(({ status }) => status).sort()).toEqual([200, 200, 200, 201])
    const [first] = sent
    expect(first!.body.suggestions.actions[0].id).toBe(uuidV5(`${body.id.toLowerCase()}:CREATE_CONTACT`))
    for (const { body: answer } of sent) expect(answer.suggestions).toEqual(first!.body.suggestions)
  })

  test('a retry with another text gets the saved note and no proposal; with other details, it does', async () => {
    const ana = await on.signIn()
    const id = randomUUID()
    const saved = await ana.call('POST', '/memories', { id, text: NOTE, language: 'es' })
    const corrected = await ana.call('POST', '/memories', { id, text: 'número de Ana 76543210', language: 'es' })
    expect(corrected).toMatchObject({ status: 200, body: { text: NOTE } })
    expect(corrected.body).not.toHaveProperty('suggestions')
    const detailed = await ana.call('POST', '/memories', { id, text: ` ${NOTE} `, language: 'es', place: 'La Paz' })
    expect(detailed).toMatchObject({ status: 200, body: { place: null, suggestions: saved.body.suggestions } })
  })

  test('only saving proposes, and the note is stored without anything of it', async () => {
    const ana = await on.signIn()
    const { body } = await ana.call('POST', '/memories', { text: NOTE, language: 'es', region: 'BO', task: { dueAt: null } })
    const { suggestions, ...note } = body
    expect(suggestions.intent).toBe('CREATE_CONTACT')
    expect(note.person).toBeNull()
    await on.indexer.drain()
    const asked = whenOn.asked.length
    const read = await ana.call('GET', `/memories/${note.id}`)
    expect(read.body).toEqual({ ...note, indexed: true })
    const edited = await ana.call('PATCH', `/memories/${note.id}`, { text: 'número de Ana 75732654', updatedAt: note.updatedAt })
    const answers = [edited, await ana.call('GET', '/memories'), await ana.call('POST', '/search', { query: 'número de Ana' }), await ana.call('POST', `/memories/${note.id}/complete`)]
    for (const { status, body: answer } of answers) {
      expect(status).toBe(200)
      expect(JSON.stringify(answer)).toContain('número de Ana')
      expect(JSON.stringify(answer)).not.toContain('suggestions')
    }
    expect(whenOn.asked).toHaveLength(asked)
  })

  test("another person's identifier is refused without reading the note", async () => {
    const [ana, luis] = [await on.signIn(), await on.signIn()]
    const id = randomUUID()
    await ana.call('POST', '/memories', { id, text: NOTE, language: 'es' })
    const asked = whenOn.asked.length
    const refused = await luis.call('POST', '/memories', { id, text: NOTE, language: 'es', region: 'BO' })
    expect(refused.status).toBe(409)
    expect(Object.keys(refused.body)).toEqual(['error'])
    expect(JSON.stringify(refused.body)).not.toMatch(/Charly|7573/)
    expect(whenOn.asked).toHaveLength(asked)
  })

  test('an app that sends neither region nor language gets an answer it can read', async () => {
    const { status, body } = await answerTo(on, { text: NOTE })
    expect(status).toBe(201)
    expect(body.suggestions).toEqual({ intent: null, score: null, entities: [], actions: [] })
  })
})

describe('a list', () => {
  const itemsOf = ({ body }: { body: any }) => body.suggestions.actions.flatMap((action: any) => action.data.items.map(({ text }: { text: string }) => text))

  test.each([
    ['en', 'Tomorrow I have to buy milk, eggs and two kilos of sugar', ['milk', 'eggs', 'two kilos of sugar']],
    ['en', 'tomorrow buy milk eggs and two pounds of sugar', ['milk', 'eggs', 'two pounds of sugar']],
    ['es', 'Comprar:\n- pan de molde\n- 2 litros de leche', ['pan de molde', '2 litros de leche']],
  ])('in %s: %s', async (language, text, items) => {
    const answer = await answerTo(on, { text, language })
    expect(answer.body.suggestions).toMatchObject({ intent: 'CREATE_CHECKLIST', actions: [{ type: 'CREATE_CHECKLIST', requiresConfirmation: true }] })
    expect(itemsOf(answer)).toEqual(items)
  })

  test.each([
    ['a story', 'es', 'Ayer compramos leche, huevos y azúcar', 'GENERAL_MEMORY'],
    ['a story', 'en', 'Yesterday we bought milk, eggs and sugar', 'GENERAL_MEMORY'],
    ['who knows if one or two', 'es', 'Comprar un regalo para Ana y Luis', null],
    ['who knows what for', 'en', 'yogurt, oats, honey', null],
    ['too many', 'es', `Comprar ${Array.from({ length: 51 }, (_, index) => `cosa${'x'.repeat(index % 7)}`).join(', ')}`, null],
    ['one too long', 'es', `Comprar pan, ${'x'.repeat(121)}`, null],
  ])('is not proposed for %s, in %s', async (_, language, text, intent) => {
    const { status, body } = await answerTo(on, { text, language })
    expect(status).toBe(201)
    expect(body.suggestions).toEqual({ intent, score: null, entities: [], actions: [] })
  })

  test('is confirmed once, however many times it is sent', async () => {
    const ana = await on.signIn()
    const id = randomUUID()
    const body = { id, text: 'Mañana comprar leche, huevos y dos kilos de azúcar', language: 'es' }
    const saved = await ana.call('POST', '/memories', body)
    const retried = await ana.call('POST', '/memories', body)
    expect(retried.body.suggestions).toEqual(saved.body.suggestions)
    const [action] = saved.body.suggestions.actions
    expect(action.data.items.map((item: { id: string }) => item.id)).toEqual([0, 1, 2].map((position) => uuidV5(`${action.id}:${position}`)))

    const checklist = action.data.items.map((item: object) => ({ ...item, completed: false }))
    const confirmation = { checklist, task: { dueAt: '2026-12-30T03:59:59.999Z', hasTime: false }, updatedAt: saved.body.updatedAt }
    const { now } = on.clock
    on.clock.now = new Date(now.getTime() + 60_000)
    const answers = [await ana.call('PATCH', `/memories/${id}`, confirmation), await ana.call('PATCH', `/memories/${id}`, confirmation)]
    expect(answers.map(({ status }) => status)).toEqual([200, 409])
    const { body: note } = await ana.call('GET', `/memories/${id}`)
    expect(note.checklist.map(({ text }: { text: string }) => text)).toEqual(['leche', 'huevos', 'dos kilos de azúcar'])
    expect(note.task).toEqual({ dueAt: '2026-12-30T03:59:59.999Z', hasTime: false, completedAt: null })
    expect(note).not.toHaveProperty('suggestions')
    on.clock.now = now
  })

  test('dismissed, leaves the note as it was', async () => {
    const ana = await on.signIn()
    const { suggestions: _, ...saved } = (await ana.call('POST', '/memories', { text: 'Comprar leche y huevos', language: 'es' })).body
    await on.indexer.drain()
    expect((await ana.call('GET', `/memories/${saved.id}`)).body).toEqual({ ...saved, indexed: true, checklist: [], task: null })
  })
})

describe('when something fails, the note is saved and nothing private is logged', () => {
  const good = new RuleClassifier()
  const fail = () => {
    throw new RangeError(`${NOTE} BO`, { cause: NOTE })
  }
  const broken = (change: object): IntentClassifier => ({
    version: 'broken-1',
    classify: async (text, language) => ({ ...(await good.classify(text, language)), ...change }),
  })
  test.each([
    ['the classifier', { classifier: { version: 'broken-1', classify: fail } }, 'RangeError'],
    ['the phone numbers', { phones: { toE164: fail } }, 'RangeError'],
    ['the action, without its entities', { classifier: broken({ entities: [] }) }, 'TypeError'],
    ['the entities, that are missing', { classifier: broken({ entities: undefined }) }, 'TypeError'],
    ['the answer, with another shape', { classifier: broken({ intent: 'OTHER' }) }, 'ZodError'],
    ['nothing', {}, null],
  ])('%s', async (_, overrides, error) => {
    const lines: string[] = []
    const api = await startApi(overrides, ON, pino({ level: 'trace' }, { write: (line) => void lines.push(line) }))
    const ana = await api.signIn()
    const id = randomUUID()
    const body = { id, text: NOTE, language: 'es', region: 'BO' }
    const [saved, retried] = [await ana.call('POST', '/memories', body), await ana.call('POST', '/memories', body)]
    expect([saved.status, retried.status]).toEqual([201, 200])
    for (const answer of [saved, retried]) expect('suggestions' in answer.body).toBe(error === null)
    expect((await ana.call('GET', `/memories/${id}`)).body.text).toBe(NOTE)
    await api.close()

    const logged = lines.join('')
    expect(logged).toContain('/v1/memories')
    expect(logged).not.toMatch(/charly|75732654|número|\bBO\b/i)
    const errors = lines.map((line) => JSON.parse(line)).filter(({ level }) => level >= 50)
    expect(errors.map((entry) => entry.error)).toEqual(error ? [error, error] : [])
  })

  test('the flag', async () => {
    const logs: unknown[] = []
    const logger = { info() {}, error: (...entry: unknown[]) => void logs.push(entry) }
    const suggester = new Suggester({ isOn: fail }, new Intents(good, logger), new LibPhoneNumbers(), logger)
    const memory = createMemory(randomUUID(), { userId: randomUUID(), spaceId: randomUUID() }, { text: NOTE, language: 'es' }, new Date())
    expect(await suggester.propose(memory, NOTE, 'BO')).toBeNull()
    expect(logs).toEqual([[{ error: 'RangeError' }, 'Could not make suggestions for a note']])
  })
})

describe('the provider of the vectors', () => {
  const provider = (generate: (texts: string[]) => Promise<number[][]>) => ({ model: 'counted-1', minSimilarity: 0, minShareOfBest: 0, generate })

  test('gets each note once, with the flag on or off, and nothing when retrying', async () => {
    for (const env of [{}, ON]) {
      const received: string[] = []
      let calls = 0
      const embeddings = provider(async (texts) => {
        calls += 1
        received.push(...texts)
        return texts.map(() => Array.from({ length: 1024 }, () => 0.03125))
      })
      const api = await startApi({ embeddings }, env)
      // Notes of other tests are indexed first.
      await api.indexer.drain()
      const before = calls
      const ana = await api.signIn()
      const body = { id: randomUUID(), text: `${NOTE}. ${randomUUID()}`, language: 'es', region: 'BO' }
      const { body: saved } = await ana.call('POST', '/memories', body)
      expect('suggestions' in saved).toBe(env === ON)
      await api.indexer.drain()
      await ana.call('POST', '/memories', body)
      await api.indexer.drain()
      expect(calls - before).toBe(1)
      expect(received.filter((text) => text === body.text)).toHaveLength(1)
      await api.close()
    }
  })

  test('is not waited for', async () => {
    let release = () => {}
    const waiting = new Promise<void>((resolve) => (release = resolve))
    const api = await startApi({ embeddings: provider(async () => { await waiting; throw new Error('down') }) }, ON)
    const ana = await api.signIn()
    const { status, body } = await ana.call('POST', '/memories', { text: NOTE, language: 'es' })
    expect([status, body.indexed, body.suggestions.intent]).toEqual([201, false, 'CREATE_CONTACT'])
    release()
    await api.close()
  })
})

describe('a phone number', () => {
  const phones = new LibPhoneNumbers()
  test.each([
    ['a mobile', '75732654', 'BO', '+59175732654'],
    ['a landline', '22441070', 'BO', '+59122441070'],
    ['a zero that is not dialled from abroad', '022441070', 'BO', '+59122441070'],
    ['a zero that is part of it', '0612345678', 'IT', '+390612345678'],
    ['the prefix of the region, without "+"', '59175732654', 'BO', '+59175732654'],
    ['a region that shares its prefix', '6045550147', 'US', '+16045550147'],
    ['"+", whatever the region', '+34612345678', 'BO', '+34612345678'],
    ['no kind of phone in the region', '55732654', 'BO', null],
    ['too short for the region', '5550147', 'US', null],
    ['the prefix of another country, without "+"', '0034612345678', 'BO', null],
    ['"+" with a number that does not exist', '+59199999999', 'BO', null],
    ['no region', '75732654', undefined, null],
  ])('%s', (_, phone, region, expected) => {
    expect(phones.toE164(phone, region)).toBe(expected)
  })
})
