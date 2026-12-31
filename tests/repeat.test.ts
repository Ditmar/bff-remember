import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, test } from 'vitest'
import { SimulatedAi } from '../src/adapters/ai/simulated.ts'
import { type ContextAnswer, contextFrom } from '../src/application/context-reader.ts'
import type { AiRequest } from '../src/application/ports.ts'
import { routeOf } from '../src/domain/assistant/route.ts'
import { lastDay, mondayFirst, occurrences, startSeries } from '../src/domain/repeat.ts'
import { startApi, type Api } from './helpers.ts'

const timeZone = 'America/La_Paz'
const workdays = mondayFirst.slice(0, 5)
/** Thursday, ten in the morning in La Paz. */
const NOW = new Date('2026-12-31T14:00:00.000Z')
/** That day at 7 pm. */
const SEVEN = '2026-12-31T23:00:00.000Z'
const DUOLINGO = 'Debo ejercitar duolingo de lunes a viernes a las 7 pm'

describe('the days of a series', () => {
  const at = (day: string, time = '23:00:00.000Z') => new Date(`${day}T${time}`)

  test('go from Friday to Monday, and end on the last day, that day included', () => {
    const rule = { days: workdays, until: '2027-01-05', timeZone }
    expect(occurrences({ dueAt: at('2026-12-31'), hasTime: true }, rule, NOW, 10)).toEqual(['2026-12-31', '2027-01-01', '2027-01-04', '2027-01-05'].map((day) => at(day)))
    expect(occurrences({ dueAt: at('2026-12-31'), hasTime: true }, rule, at('2026-12-31'), 1)).toEqual([at('2027-01-01')])
  })

  test('keep the hour of the clock when the time changes', () => {
    const rule = { days: ['saturday', 'sunday', 'monday'] as const, until: '2027-03-29', timeZone: 'Europe/Madrid' }
    // Madrid goes from +1 to +2 on Sunday, March 28.
    expect(occurrences({ dueAt: new Date('2027-03-27T18:30:00.000Z'), hasTime: true }, { ...rule, days: [...rule.days] }, NOW, 9).map((date) => date.toISOString())).toEqual([
      '2027-03-27T18:30:00.000Z', '2027-03-28T17:30:00.000Z', '2027-03-29T17:30:00.000Z',
    ])
  })

  test('without a time, each lasts its whole day', () => {
    expect(occurrences({ dueAt: new Date('2027-01-01T03:59:59.999Z'), hasTime: false }, { days: ['friday'], until: '2027-01-31', timeZone }, NOW, 2)).toEqual([at('2027-01-02', '03:59:59.999Z'), at('2027-01-09', '03:59:59.999Z')])
  })

  test('start on the first that is right and to come, and last three months if nobody says it', () => {
    // On Saturday, for something from Monday to Friday.
    expect(startSeries({ dueAt: at('2027-01-02'), hasTime: true }, { days: ['friday', 'monday', 'monday'], timeZone }, NOW)).toEqual({
      dueAt: at('2027-01-04'), repeat: { days: ['monday', 'friday'], until: '2027-04-03', timeZone, last: null },
    })
    // At nine, when it is ten.
    expect(startSeries({ dueAt: at('2026-12-31', '13:00:00.000Z'), hasTime: true }, { days: workdays, timeZone }, NOW).dueAt).toEqual(at('2027-01-01', '13:00:00.000Z'))
    expect(() => startSeries({ dueAt: at('2027-01-02'), hasTime: true }, { days: ['monday'], until: '2027-01-03', timeZone }, NOW)).toThrow('None of those days')
  })

  test('how long they last', () => {
    expect(lastDay('2027-01-04', { count: 1, unit: 'week' })).toBe('2027-01-10')
    expect(lastDay('2027-01-04', { count: 3, unit: 'month' })).toBe('2027-04-03')
    expect(lastDay('2027-01-04', { count: 1, unit: 'day' })).toBe('2027-01-04')
  })
})

let api: Api
afterEach(() => api?.close())
const start = async (env: Record<string, string> = { FLAG_SERIES: 'on' }, ai: SimulatedAi | null = null) => {
  api = await startApi({ ai }, env)
  api.clock.now = NOW
  return api.signIn()
}
type Person = Awaited<ReturnType<Api['signIn']>>
const repeat = { days: workdays, until: '2027-01-04', timeZone }
const save = (person: Person, task: object) => person.call('POST', '/memories', { id: randomUUID(), text: DUOLINGO, task })

describe('a series in the API', () => {
  test('is one memory, that goes on to the next one each time, and ends', async () => {
    let ana = await start()
    const { status, body } = await save(ana, { dueAt: SEVEN, repeat })
    expect(status).toBe(201)
    expect(body.task).toEqual({ dueAt: SEVEN, hasTime: true, completedAt: null, repeat: { ...repeat, upcoming: [SEVEN, '2027-01-01T23:00:00.000Z', '2027-01-04T23:00:00.000Z'] } })
    const done = async (dueAt?: string) => (await ana.call('POST', `/memories/${body.id}/complete`, dueAt ? { dueAt } : undefined)).body.task

    expect((await done(SEVEN)).dueAt).toBe('2027-01-01T23:00:00.000Z')
    // The answer was lost and it is sent again.
    expect((await done(SEVEN)).dueAt).toBe('2027-01-01T23:00:00.000Z')
    expect((await ana.call('POST', `/memories/${body.id}/reopen`)).body.task).toMatchObject({ dueAt: SEVEN, completedAt: null })
    expect((await ana.call('POST', `/memories/${body.id}/reopen`)).body.task.dueAt).toBe(SEVEN)

    // Those of Thursday and Friday were missed: on Monday morning it is about the one of Monday.
    api.clock.now = new Date('2027-01-04T14:00:00.000Z')
    ana = await api.signIn(ana.email)
    expect(await done(SEVEN)).toMatchObject({ dueAt: '2027-01-04T23:00:00.000Z', completedAt: null })
    expect(await done('2027-01-04T23:00:00.000Z')).toMatchObject({ dueAt: '2027-01-04T23:00:00.000Z', completedAt: '2027-01-04T14:00:00.000Z', repeat: { upcoming: [] } })
    expect((await ana.call('GET', '/memories?status=pending')).body.total).toBe(0)
    expect((await ana.call('POST', `/memories/${body.id}/reopen`)).body.task.completedAt).toBeNull()
    expect((await ana.call('GET', '/memories')).body.total).toBe(1)
  })

  test('can be changed and stopped, and an app that does not know them leaves them as they are', async () => {
    const ana = await start()
    const { body } = await save(ana, { dueAt: SEVEN, repeat })
    let updatedAt = body.updatedAt
    const edit = async (task: object | null) => {
      const answer = await ana.call('PATCH', `/memories/${body.id}`, { task, updatedAt })
      expect(answer.status).toBe(200)
      updatedAt = answer.body.updatedAt
      return answer.body.task
    }
    const eight = '2027-01-01T00:00:00.000Z'
    expect(await edit({ dueAt: eight })).toMatchObject({ dueAt: eight, repeat: { days: workdays, upcoming: [eight, '2027-01-02T00:00:00.000Z', '2027-01-05T00:00:00.000Z'] } })
    expect(await edit({ dueAt: eight, repeat: { days: ['tuesday'], until: '2027-02-01', timeZone } })).toMatchObject({ dueAt: '2027-01-06T00:00:00.000Z', repeat: { days: ['tuesday'] } })
    expect(await edit({ dueAt: '2027-01-06T00:00:00.000Z', repeat: null })).toEqual({ dueAt: '2027-01-06T00:00:00.000Z', hasTime: true, completedAt: null })
  })

  test('is found on each of its days, and not on the others', async () => {
    const ana = await start()
    const { body } = await save(ana, { dueAt: SEVEN, repeat: { ...repeat, until: '2027-01-15' } })
    const other = await ana.call('POST', '/memories', { text: 'Dentista', task: { dueAt: '2027-01-05T14:00:00.000Z' } })
    const on = async (day: string, names = ['dateFrom', 'dateTo'], more = '') => {
      const from = new Date(`${day}T04:00:00.000Z`)
      const { items, total } = (await ana.call('GET', `/memories?${names[0]}=${from.toISOString()}&${names[1]}=${new Date(from.getTime() + 86_400_000).toISOString()}${more}`)).body
      expect(total).toBe(items.length)
      return items.map(({ id }: { id: string }) => id)
    }
    for (const names of [['dateFrom', 'dateTo'], ['dueFrom', 'dueTo']]) {
      expect(await on('2026-12-31', names)).toEqual([body.id])
      expect(await on('2027-01-02', names)).toEqual([])
      // By time: the dentist is in the morning.
      expect(await on('2027-01-05', names, '&status=pending')).toEqual([other.body.id, body.id])
      expect(await on('2027-01-15', names)).toEqual([body.id])
      expect(await on('2027-01-18', names)).toEqual([])
    }
  })

  test('refuses what makes no sense', async () => {
    const ana = await start()
    for (const task of [
      { dueAt: null, repeat }, { dueAt: SEVEN, repeat: { ...repeat, days: [] } }, { dueAt: SEVEN, repeat: { ...repeat, days: ['someday'] } },
      { dueAt: SEVEN, repeat: { ...repeat, timeZone: 'Mars' } }, { dueAt: SEVEN, repeat: { ...repeat, until: '2026-12-01' } },
    ]) expect((await save(ana, task)).status).toBe(400)
  })

  test('with the flag off no new ones are made, and those that exist go on', async () => {
    const ana = await start({ FLAG_SERIES: 'on' })
    const { body } = await save(ana, { dueAt: SEVEN, repeat })
    await api.close()
    api = await startApi({}, {})
    api.clock.now = NOW
    const again = { call: (method: 'POST' | 'PATCH', url: string, data?: object) => api.call(method, url, data, ana.accessToken) }
    expect((await again.call('POST', '/memories', { text: 'x', task: { dueAt: SEVEN, repeat } })).body.error.code).toBe('feature_off')
    expect((await again.call('PATCH', `/memories/${body.id}`, { updatedAt: body.updatedAt, task: { dueAt: SEVEN, repeat: { ...repeat, days: ['monday'] } } })).body.task.repeat.days).toEqual(['monday'])
    expect((await again.call('POST', `/memories/${body.id}/complete`)).status).toBe(200)
  })
})

describe('the assistant', () => {
  const done = { text: 'Listo, hasta el 30 de marzo.', kind: 'done', sources: [] }
  /** Asks for one tool, and then answers. */
  const using = (name: string, args: object) => new SimulatedAi((request: AiRequest) => (request.messages.at(-1)!.role === 'tool' ? done : { calls: [[name, args]] }))
  const say = (person: Person, text: string) => person.call('POST', '/chat/messages', { id: randomUUID(), language: 'es', timeZone, content: { type: 'text', text } })
  const on = { FLAG_SERIES: 'on', FLAG_AGENT: 'on' }

  test('saves a series with one tool, in the zone of the person, and answers with its last day', async () => {
    // It says another zone, and it does not count.
    const ai = using('create_reminder', { text: DUOLINGO, due: { at: '2026-12-31T19:00:00-04:00', hasTime: true }, repeat: { days: workdays, lasts: { count: 3, unit: 'month' }, timeZone: 'Asia/Tokyo' } })
    const ana = await start(on, ai)
    const { status, body } = await say(ana, `${DUOLINGO} por 3 meses`)
    expect(status).toBe(200)
    expect(body.message.reply.actions).toMatchObject([{ status: 'done', memory: { due: { at: SEVEN, repeat: { days: workdays, until: '2027-03-30' } } } }])
    const { items } = (await ana.call('GET', '/memories')).body
    expect(items).toMatchObject([{ text: DUOLINGO, task: { dueAt: SEVEN, repeat: { days: workdays, until: '2027-03-30', timeZone } } }])
    expect(items[0].task.repeat.upcoming).toHaveLength(30)
    expect(ai.requests.at(-1)!.messages.at(-1)).toMatchObject({ role: 'tool', isError: false, text: expect.stringContaining('2027-03-30') })
  })

  test('marks only the next one as done, and can stop it', async () => {
    const ana = await start(on, new SimulatedAi(() => done))
    const { body } = await save(ana, { dueAt: SEVEN, repeat })
    const use = (args: object) => api.toolbox.write({ userId: ana.user.id }, 'update_memory', { memoryId: body.id, ...args }, { key: randomUUID(), origin: 'test' })
    expect((await use({ completed: true })).output).toMatchObject({ status: 'done', memory: { task: { dueAt: '2027-01-01T23:00:00.000Z', completedAt: null } } })
    expect((await use({ completed: false })).output).toMatchObject({ memory: { task: { dueAt: SEVEN } } })
    // To change it, the person is asked, and sees both.
    expect((await use({ repeat: null })).output).toMatchObject({ status: 'needs_confirmation', proposal: { before: { task: { repeat: { days: workdays } } }, after: { task: { dueAt: SEVEN } } } })
    expect((await use({ repeat: { days: ['monday'] } })).output).toMatchObject({ proposal: { after: { task: { dueAt: '2027-01-04T23:00:00.000Z', repeat: { days: ['monday'] } } } } })
  })

  test('says that it was not done with the flag off', async () => {
    const ai = using('create_reminder', { text: DUOLINGO, due: { at: '2026-12-31T19:00:00-04:00', hasTime: true }, repeat: { days: workdays } })
    const ana = await start({ FLAG_AGENT: 'on' }, ai)
    await say(ana, DUOLINGO)
    expect(ai.requests[1]!.messages.at(-1)).toMatchObject({ isError: true, text: expect.stringContaining('feature_off') })
    expect((await ana.call('GET', '/memories')).body.total).toBe(0)
  })

  test.each([
    ['es', DUOLINGO], ['es', 'Recuérdame los martes sacar la basura'], ['es', 'Recuérdame tomar la pastilla todos los días a las 8'], ['es', 'debo regar las plantas entre semana'],
    ['en', 'Remind me to stretch on weekdays'], ['en', 'remind me daily at 8 to take the pill'],
  ] as const)('no rule takes it for something else (%s): %s', (language, text) => {
    // As if the phone had read a date in it.
    for (const mentioned of [null, { at: new Date(SEVEN), hasTime: true }]) expect(routeOf(text, language, { mentioned })).toEqual({ to: 'agent' })
  })

  test('a debt and an errand on a date go as before', () => {
    expect(routeOf('Debo 50 a Juan', 'es')).toEqual({ to: 'save' })
    expect(routeOf('Recuérdame pagar la luz el lunes', 'es', { mentioned: { at: new Date(SEVEN), hasTime: true } }).to).toBe('remind')
  })
})

describe('saving with the AI', () => {
  const nothing: ContextAnswer = { person: null, place: null, item: null, todo: true, when: null, repeat: null }
  const week = { days: [...workdays], lasts: null, until: null, quote: 'de lunes a viernes' }
  const when = { day: '2026-12-31', time: '19:00', quote: 'a las 7 pm' }
  const read = (given: Partial<ContextAnswer>, canRepeat = true) => contextFrom({ text: DUOLINGO, timeZone }, { ...nothing, ...given }, NOW, canRepeat)

  test('reads the series, for as long as the note says or for three months', () => {
    expect(read({ when, repeat: week })).toMatchObject({ task: { dueAt: new Date(SEVEN), hasTime: true, repeat: { days: workdays, until: '2027-03-30', timeZone } }, mentionedDate: null })
    expect(read({ when, repeat: { ...week, lasts: { count: 2, unit: 'week' } } }).task?.repeat?.until).toBe('2027-01-13')
    expect(read({ when, repeat: { ...week, until: '2027-06-30' } }).task?.repeat?.until).toBe('2027-06-30')
    expect(read({ repeat: week }).task).toMatchObject({ dueAt: new Date('2027-01-01T03:59:59.999Z'), hasTime: false, repeat: { days: workdays } })
  })

  test('is only once if the note does not say those days, makes no sense or the flag is off', () => {
    const once = { dueAt: new Date(SEVEN), hasTime: true }
    expect(read({ when, repeat: { ...week, quote: 'todos los días' } }).task).toEqual(once)
    expect(read({ when, repeat: { ...week, days: [] } }).task).toEqual(once)
    expect(read({ when, repeat: { ...week, until: '2020-01-01' } }).task).toEqual(once)
    expect(read({ when, repeat: week }, false).task).toEqual(once)
  })

  test('its answer can be saved as it comes', async () => {
    const ana = await start({ FLAG_SERIES: 'on', FLAG_ASSISTED_SAVE: 'on' }, new SimulatedAi(() => ({ ...nothing, when, repeat: week })))
    const { context } = (await ana.call('POST', '/memories/context', { text: DUOLINGO, timeZone })).body
    expect(context.task).toEqual({ dueAt: SEVEN, hasTime: true, repeat: { days: workdays, until: '2027-03-30', timeZone } })
    expect(await save(ana, context.task)).toMatchObject({ status: 201, body: { task: { repeat: { until: '2027-03-30' } } } })
  })
})
