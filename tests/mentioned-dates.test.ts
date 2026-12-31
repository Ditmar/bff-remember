import { afterEach, describe, expect, test } from 'vitest'
import { startApi, type Api } from './helpers.ts'

let api: Api
afterEach(() => api.close())

type Person = Awaited<ReturnType<Api['signIn']>>
type Body = { text: string; mentionedDate?: { at: string; hasTime: boolean } | null }

// December 30, 2026, in La Paz.
const DAY = 'dateFrom=2026-12-30T00:00:00-04:00&dateTo=2026-12-31T00:00:00-04:00'
const allDay = { at: '2026-12-31T03:59:59.999Z', hasTime: false }
const atTen = { at: '2026-12-30T14:00:00.000Z', hasTime: true }

const texts = (body: { items: Body[] }) => body.items.map(({ text }) => text)
const save = async (person: Person, body: object) => {
  const answer = await person.call('POST', '/memories', body)
  expect(answer.status).toBe(201)
  return answer.body
}
const on = async (person: Person, query = DAY) => (await person.call('GET', `/memories?${query}`)).body

describe('the date that a memory mentions', () => {
  test('finds it on its day, and is nothing to do', async () => {
    api = await startApi()
    const ana = await api.signIn()
    const saved = await save(ana, { text: 'pasado mañana tengo que ir al doctor', language: 'es', mentionedDate: allDay })
    expect(saved).toMatchObject({ task: null, mentionedDate: allDay })
    expect((await ana.call('GET', `/memories/${saved.id}`)).body.mentionedDate).toEqual(allDay)

    expect(texts(await on(ana))).toEqual(['pasado mañana tengo que ir al doctor'])
    expect(await on(ana, 'dateFrom=2026-12-31T00:00:00-04:00')).toMatchObject({ items: [], total: 0 })
    expect(await on(ana, 'dateTo=2026-12-30T00:00:00-04:00')).toMatchObject({ items: [], total: 0 })
    // Neither pending, nor on the days that reminders and older apps ask for.
    expect((await on(ana, 'status=pending')).items).toEqual([])
    expect((await on(ana, DAY.replaceAll('date', 'due'))).items).toEqual([])
  })

  test('to-dos and other memories come together by time, once each, and the date of the to-do is worth more', async () => {
    api = await startApi()
    const ana = await api.signIn()
    // Before those days: the API refuses a to-do in the past.
    api.clock.now = new Date('2026-12-28T14:00:00.000Z')
    const dentist = { dueAt: '2026-12-30T19:00:00.000Z' }
    await save(ana, { text: 'all day', mentionedDate: allDay })
    await save(ana, { text: 'both, the same day', task: dentist, mentionedDate: allDay })
    await save(ana, { text: 'mentions ten', mentionedDate: atTen })
    await save(ana, { text: 'moved to another day', task: { dueAt: '2027-01-02T19:00:00.000Z' }, mentionedDate: allDay })
    await save(ana, { text: 'a to-do without a date', task: { dueAt: null }, mentionedDate: { ...atTen, at: '2026-12-30T15:00:00.000Z' } })
    await save(ana, { text: 'nothing' })
    const day = await on(ana)
    expect(texts(day)).toEqual(['mentions ten', 'a to-do without a date', 'both, the same day', 'all day'])
    expect(day.total).toBe(4)
    expect(texts(await on(ana, `${DAY}&status=pending`))).toEqual(['a to-do without a date', 'both, the same day'])
  })

  test('comes in pages, without repeating or skipping those of the same time', async () => {
    api = await startApi()
    const ana = await api.signIn()
    for (let index = 0; index < 7; index++) await save(ana, { text: `note ${index}`, mentionedDate: index < 5 ? allDay : atTen })
    const seen: string[] = []
    let next: string | null = null
    do {
      const page = await on(ana, `${DAY}&limit=3${next ? `&cursor=${next}` : ''}`)
      expect(page.total).toBe(7)
      seen.push(...texts(page))
      next = page.next
    } while (next)
    expect(seen).toHaveLength(7)
    expect(new Set(seen).size).toBe(7)
    expect(seen.slice(0, 2).sort()).toEqual(['note 5', 'note 6'])
    expect((await ana.call('GET', `/memories?${DAY}&cursor=x`)).status).toBe(400)
  })

  test('belongs to its owner', async () => {
    api = await startApi()
    const [ana, eva] = [await api.signIn(), await api.signIn()]
    await save(ana, { text: 'of Ana', mentionedDate: allDay })
    await save(eva, { text: 'of Eva', mentionedDate: allDay })
    expect(texts(await on(ana))).toEqual(['of Ana'])
    expect(texts(await on(eva))).toEqual(['of Eva'])
  })

  test('changes with the words', async () => {
    api = await startApi()
    const ana = await api.signIn()
    let memory = await save(ana, { text: 'mañana doctor', mentionedDate: allDay })
    const edit = async (changes: object) => {
      const { status, body } = await ana.call('PATCH', `/memories/${memory.id}`, { ...changes, updatedAt: memory.updatedAt })
      expect(status).toBe(200)
      memory = body
      return body.mentionedDate
    }
    expect(await edit({ place: 'La Paz' })).toEqual(allDay)
    expect(await edit({ text: 'mañana doctor' })).toEqual(allDay)
    expect(await edit({ text: 'el 30 a las 10 doctor', mentionedDate: atTen })).toEqual(atTen)
    // With a list, everything is written in one statement.
    const checklist = [{ id: '0b8f6c1e-3a52-4d7e-9c11-5e2a7f4b9d01', text: 'x', completed: false }]
    expect(await edit({ checklist })).toEqual(atTen)
    expect(await edit({ checklist: [], mentionedDate: allDay })).toEqual(allDay)
    // An app from before this field: the old date is not about the new words.
    expect(await edit({ text: 'doctor' })).toBeNull()
    expect((await on(ana)).items).toEqual([])

    const listed = await save(ana, { text: 'with a list', checklist, mentionedDate: atTen })
    expect(listed.mentionedDate).toEqual(atTen)
    expect(texts(await on(ana))).toEqual(['with a list'])
  })

  test('never stops a memory from being saved, and works with the flag off', async () => {
    api = await startApi({}, { FLAG_MENTIONED_DATES: 'off' })
    const ana = await api.signIn()
    expect((await ana.call('GET', '/flags')).body.flags.mentionedDates).toBe(false)
    const wrong = [{ at: 'tomorrow', hasTime: true }, { at: '9999-01-01T00:00:00Z', hasTime: true }, { at: atTen.at }, 'x', { ...atTen, more: 1 }]
    for (const mentionedDate of [null, ...wrong]) {
      expect(await save(ana, { text: 'x', mentionedDate })).toMatchObject({ text: 'x', mentionedDate: null })
    }
    // An app can have an old value of the flag.
    expect((await save(ana, { text: 'x', mentionedDate: atTen })).mentionedDate).toEqual(atTen)
  })

  test('explains dates in the wrong order', async () => {
    api = await startApi()
    const ana = await api.signIn()
    const { status, body } = await ana.call('GET', '/memories?dateFrom=2026-12-31T00:00:00Z&dateTo=2026-12-30T00:00:00Z')
    expect(status).toBe(400)
    expect(body.error.fields).toEqual({ dateTo: 'It has to be after dateFrom.' })
  })
})
