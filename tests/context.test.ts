import { randomUUID } from 'node:crypto'
import { pino } from 'pino'
import { afterEach, describe, expect, test } from 'vitest'
import { SimulatedAi } from '../src/adapters/ai/simulated.ts'
import { type ContextAnswer, contextFrom, contextRequest } from '../src/application/context-reader.ts'
import { AiError } from '../src/application/ai.ts'
import { startApi, type Api } from './helpers.ts'

// Thursday, ten in the morning in La Paz.
const NOW = new Date('2026-12-31T14:00:00.000Z')
const timeZone = 'America/La_Paz'
const nothing: ContextAnswer = { person: null, place: null, item: null, todo: false, when: null, repeat: null }
const read = (text: string, given: Partial<ContextAnswer>, zone = timeZone) => contextFrom({ text, timeZone: zone }, { ...nothing, ...given }, NOW)

describe('what is taken from the answer of the AI', () => {
  test('who, where, what and when, in the time of the person', () => {
    const text = 'Mañana a las 3 llevo la lavadora al taller con Carlos'
    expect(read(text, { person: 'Carlos', place: 'taller', item: 'lavadora', todo: true, when: { day: '2027-01-01', time: '15:00', quote: 'Mañana a las 3' } })).toEqual({
      person: 'Carlos', place: 'taller', item: 'lavadora', task: { dueAt: new Date('2027-01-01T19:00:00.000Z'), hasTime: true }, mentionedDate: null,
    })
  })

  test('nothing that is not written in the note', () => {
    expect(read('Compré la escalera', { person: 'Carlos', place: ' ', item: 'Escalera' })).toMatchObject({ person: null, place: null, item: 'Escalera' })
    expect(read('Pagar la luz', { todo: true, when: { day: '2027-01-01', time: '09:00', quote: 'mañana a las 9' } })).toMatchObject({ task: { dueAt: null, hasTime: false }, mentionedDate: null })
    expect(read(`Hablé con ${'a'.repeat(121)}`, { person: 'a'.repeat(121) }).person).toBeNull()
  })

  test('a day without an hour lasts until its end, even if the AI makes one up', () => {
    const dueAt = new Date('2027-01-02T03:59:59.999Z')
    for (const time of [null, '09:00', '9 am']) {
      expect(read('Pagar la luz mañana en la mañana', { todo: true, when: { day: '2027-01-01', time, quote: 'mañana en la mañana' } }).task).toEqual({ dueAt, hasTime: false })
    }
  })

  test('minutes are exact', () => {
    expect(read('Reunión hoy 18:20', { todo: true, when: { day: '2026-12-31', time: '18:20', quote: 'hoy 18:20' } }).task?.dueAt?.toISOString()).toBe('2026-12-31T22:20:00.000Z')
  })

  test('what has passed or is only a fact warns nobody', () => {
    const at = new Date('2026-12-31T03:59:59.999Z')
    const when = { day: '2026-12-30', time: null, quote: 'ayer' }
    expect(read('Ayer vi a Ana', { person: 'Ana', when })).toMatchObject({ task: null, mentionedDate: { at, hasTime: false } })
    // The API refuses a to-do with a date that has passed.
    expect(read('Tenía que pagar ayer', { todo: true, when })).toMatchObject({ task: { dueAt: null, hasTime: false }, mentionedDate: { at } })
  })

  test('a day that does not exist is no date', () => {
    expect(read('El 31 de febrero', { when: { day: '2027-02-31', time: null, quote: '31 de febrero' } }).mentionedDate).toBeNull()
  })

  test('the AI gets the day of the person, and those around it with their names', () => {
    // It is already Friday in Madrid.
    const { messages } = contextRequest({ text: 'hola', writtenAt: new Date('2026-12-31T23:30:00.000Z'), timeZone: 'Europe/Madrid' })
    const sent = JSON.parse(messages[0]!.role === 'user' ? messages[0]!.text : '')
    expect(sent).toMatchObject({ written: '2027-01-01T00:30', weekday: 'Friday', note: 'hola' })
    expect(Object.keys(sent.days)).toHaveLength(22)
    expect(sent.days).toMatchObject({ '2026-12-25': 'Friday', '2027-01-04': 'Monday' })
  })
})

describe('POST /memories/context', () => {
  let api: Api
  afterEach(() => api.close())
  const start = async (ai: SimulatedAi | null, env: Record<string, string> = { FLAG_ASSISTED_SAVE: 'on' }, logger = pino({ level: 'silent' })) => {
    api = await startApi({ ai }, env, logger)
    api.clock.now = NOW
    return api.signIn()
  }
  const body = { text: 'Mañana a las 3 veo a Ana', timeZone }
  const answer = { ...nothing, person: 'Ana', todo: true, when: { day: '2027-01-01', time: '15:00', quote: 'Mañana a las 3' } }

  test('answers with the context, and stores nothing', async () => {
    const ai = new SimulatedAi(() => answer)
    const ana = await start(ai)
    expect(await ana.call('POST', '/memories/context', body)).toEqual({
      status: 200, body: { context: { person: 'Ana', place: null, item: null, task: { dueAt: '2027-01-01T19:00:00.000Z', hasTime: true }, mentionedDate: null } },
    })
    expect((await ana.call('GET', '/memories')).body.total).toBe(0)
    // "Tomorrow" is the one of when it was written.
    await ana.call('POST', '/memories/context', { ...body, writtenAt: '2026-12-20T14:00:00.000Z' })
    expect(ai.requests.map(({ messages }) => JSON.parse((messages[0] as { text: string }).text).written)).toEqual(['2026-12-31T10:00', '2026-12-20T10:00'])
  })

  test('its answer can be saved as it comes', async () => {
    const ana = await start(new SimulatedAi(() => answer))
    const { context } = (await ana.call('POST', '/memories/context', body)).body
    const saved = await ana.call('POST', '/memories', { id: randomUUID(), text: body.text, ...context })
    expect(saved).toMatchObject({ status: 201, body: { person: 'Ana', task: { dueAt: '2027-01-01T19:00:00.000Z', hasTime: true } } })
  })

  test('does not call the AI while the flag is off, which is the default', async () => {
    const ai = new SimulatedAi(() => answer)
    const ana = await start(ai, {})
    expect((await ana.call('GET', '/flags')).body.flags.assistedSave).toBe(false)
    expect(await ana.call('POST', '/memories/context', body)).toMatchObject({ status: 403, body: { error: { code: 'feature_off' } } })
    expect(ai.requests).toEqual([])
  })

  test('is off without an AI, whatever the flag says', async () => {
    const ana = await start(null)
    expect((await ana.call('GET', '/flags')).body.flags.assistedSave).toBe(false)
    expect((await ana.call('POST', '/memories/context', body)).status).toBe(403)
  })

  test('an AI that fails, or answers something else, is no context, and the words are not logged', async () => {
    const lines: string[] = []
    let result: () => unknown = () => { throw new AiError('The AI did not respond', true) }
    const ana = await start(new SimulatedAi(() => result()), undefined, pino({ level: 'error' }, { write: (line: string) => void lines.push(line) }))
    expect(await ana.call('POST', '/memories/context', body)).toEqual({ status: 200, body: { context: null } })
    result = () => ({ person: 'Ana' })
    expect(await ana.call('POST', '/memories/context', body)).toEqual({ status: 200, body: { context: null } })
    expect(lines.length).toBeGreaterThan(0)
    expect(lines.join()).not.toContain('Ana')
  })

  test('without a budget there is no context', async () => {
    const ai = new SimulatedAi(() => answer)
    const ana = await start(ai, { FLAG_ASSISTED_SAVE: 'on', AI_MONTHLY_BUDGET_USD: '0' })
    expect((await ana.call('POST', '/memories/context', body)).body).toEqual({ context: null })
    expect(ai.requests).toEqual([])
  })

  test('needs a session, words and a time zone', async () => {
    const ana = await start(new SimulatedAi(() => answer))
    expect((await api.call('POST', '/memories/context', body)).status).toBe(401)
    for (const wrong of [{ ...body, text: ' ' }, { ...body, timeZone: 'Mars' }, { text: 'a' }]) expect((await ana.call('POST', '/memories/context', wrong)).status).toBe(400)
  })
})
