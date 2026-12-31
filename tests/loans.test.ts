import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest'
import { connect, type PrismaClient } from '../src/adapters/persistence/prisma.ts'
import { type LoanData, type LoanNote, loansOf, readLoans } from '../src/domain/loans.ts'
import { plusMinutes, startApi, type Api } from './helpers.ts'

type Person = Awaited<ReturnType<Api['signIn']>>
const START = new Date('2026-12-30T14:00:00.000Z')

describe('the rules read', () => {
  const loan = (event: LoanData['event'], thing: string, person: string | null) => [{ event, thing, person }]
  test.each<[string, LoanData[]]>([
    ['Presté la escalera a Carlos', loan('lent', 'la escalera', 'Carlos')],
    ['Ayer le presté a Carlos Pérez mi taladro nuevo.', loan('lent', 'mi taladro nuevo', 'Carlos Pérez')],
    ['Le presté mi taladro', loan('lent', 'mi taladro', null)],
    ['le preste mi taladro a mi hermano ayer', loan('lent', 'mi taladro', 'mi hermano')],
    ['Carlos devolvió la escalera', loan('returned', 'la escalera', 'Carlos')],
    ['Carlos ya me devolvió la escalera', loan('returned', 'la escalera', 'Carlos')],
    ['Ya devolvió Carlos la escalera', loan('returned', 'la escalera', 'Carlos')],
    ['Ana me prestó su libro de cocina', loan('borrowed', 'su libro de cocina', 'Ana')],
    ['Le devolví el libro a Ana', loan('gave_back', 'el libro', 'Ana')],
    ['Presté la escalera y el taladro a Carlos', [...loan('lent', 'la escalera', 'Carlos'), ...loan('lent', 'el taladro', 'Carlos')]],
    ['I lent my ladder to Carlos', loan('lent', 'my ladder', 'Carlos')],
    ['I lent him my drill', loan('lent', 'my drill', null)],
    ['Yesterday I lent my brother the red bike', loan('lent', 'the red bike', 'my brother')],
    ['Carlos borrowed my ladder', loan('lent', 'my ladder', 'Carlos')],
    ['I borrowed the tent from Emma', loan('borrowed', 'the tent', 'Emma')],
    ['Carlos returned the ladder', loan('returned', 'the ladder', 'Carlos')],
    ['I gave back the tent to Emma', loan('gave_back', 'the tent', 'Emma')],
  ])('%s', (text, expected) => {
    expect(readLoans(text, null)).toEqual(expected)
  })

  test.each([
    'Presté atención a Carlos', 'Carlos no devolvió la escalera', 'No le presté el taladro a Carlos', '¿Le presté el taladro a Carlos?',
    'Quiero prestar la escalera a Carlos', 'Ella devolvió la escalera', 'Alguien devolvió la escalera', 'Nadie devolvió la escalera',
    'Presté la escalera que compré a Carlos', 'Comprar la escalera a Carlos', 'Did Carlos return the ladder?', 'Someone returned the ladder',
    'Carlos has not returned the ladder', 'Presté la escalera a Carlos pero quiere el taladro', '',
  ])('nothing in: %s', (text) => {
    expect(readLoans(text, null)).toBeNull()
  })

  test('only in the language of the note, and fast with long ones', () => {
    expect(readLoans('Presté la escalera a Carlos', 'en')).toBeNull()
    const start = performance.now()
    readLoans(`Presté ${'la escalera '.repeat(330)}`, 'es')
    readLoans(`Presté ${'la escalera y '.repeat(280)}`, 'es')
    readLoans('Carlos '.repeat(570), null)
    expect(performance.now() - start).toBeLessThan(200)
  })
})

describe('what is still lent', () => {
  let minute = 0
  const said = (event: LoanData['event'], thing: string, person: string | null, more: Partial<LoanNote> = {}): LoanNote => ({
    memoryId: `m${minute}`, factId: `${thing}/${event}/${person}`, authorId: 'ana', at: plusMinutes(START, minute++), confirmed: false,
    data: { event, thing, person }, ...more,
  })
  const things = ({ open }: ReturnType<typeof loansOf>) => open.map(({ thing, person }) => `${thing} · ${person}`)
  const asked = ({ questions }: ReturnType<typeof loansOf>) => questions.map(({ about, thing, options }) => [about, thing, ...options])
  const three = () => [said('lent', 'la escalera', 'Carlos'), said('lent', 'mi taladro', null), said('returned', 'la escalera', 'Carlos')]

  test('is only the drill, if it is clear who Carlos is', () => {
    const result = loansOf(three(), ['Ana', 'Carlos'])
    expect(things(result)).toEqual(['mi taladro · Carlos'])
    // Who "le" is was guessed.
    expect(result.open[0]!.certain).toBe(false)
    expect(result.questions).toEqual([])
  })

  test('is asked when there are two people called Carlos, and settled by saying who', () => {
    const people = ['Carlos Pérez', 'Carlos Gómez']
    const notes = three()
    const result = loansOf(notes, people)
    expect(things(result)).toEqual(['la escalera · Carlos', 'mi taladro · null'])
    expect(asked(result)).toEqual([['person', 'la escalera', ...people], ['person', 'mi taladro'], ['person', 'la escalera', ...people]])
    for (const i of [0, 2]) notes[i] = { ...notes[i]!, confirmed: true, data: { ...notes[i]!.data, person: 'Carlos Pérez' } }
    const settled = loansOf(notes, people)
    expect(things(settled)).toEqual(['mi taladro · Carlos Pérez'])
    expect(settled.questions).toEqual([])
  })

  test('one full name is the same person as the short one', () => {
    expect(things(loansOf([said('lent', 'la escalera', 'Carlos'), said('returned', 'escalera', 'carlos perez')], ['Carlos Pérez']))).toEqual([])
  })

  test('does not guess who is "le" with nobody, with several, or long after', () => {
    expect(asked(loansOf([said('lent', 'mi taladro', null)], []))).toEqual([['person', 'mi taladro']])
    const two = [said('lent', 'la escalera', 'Carlos'), said('lent', 'la carpa', 'Ana'), said('lent', 'mi taladro', null)]
    expect(asked(loansOf(two, []))).toEqual([['person', 'mi taladro', 'Carlos', 'Ana']])
    const late = [said('lent', 'la escalera', 'Carlos'), said('lent', 'mi taladro', null, { at: plusMinutes(START, 3 * 24 * 60) })]
    expect(asked(loansOf(late, []))).toEqual([['person', 'mi taladro']])
    const others = [said('lent', 'la escalera', 'Carlos', { authorId: 'luis' }), said('lent', 'mi taladro', null)]
    expect(asked(loansOf(others, []))).toEqual([['person', 'mi taladro']])
  })

  test('does not choose between two loans, nor close one of someone else', () => {
    const two = [said('lent', 'la escalera', 'Carlos'), said('lent', 'la escalera', 'Ana'), said('returned', 'la escalera', null)]
    // The last name was of two people: it can't be guessed either.
    expect(things(loansOf(two, []))).toHaveLength(2)
    expect(asked(loansOf(two, []))).toEqual([['loan', 'la escalera', 'la escalera · Carlos', 'la escalera · Ana']])
    const other = loansOf([said('lent', 'la escalera', 'Carlos'), said('returned', 'la escalera', 'Ana')], [])
    expect(things(other)).toEqual(['la escalera · Carlos'])
    expect(asked(other)).toEqual([['loan', 'la escalera', 'la escalera · Carlos']])
    expect(asked(loansOf([said('returned', 'la escalera', 'Ana')], []))).toEqual([['not_found', 'la escalera']])
  })

  test('keeps apart what was borrowed, counts once what was said twice, and can be lent again', () => {
    const notes = [said('borrowed', 'el libro', 'Ana'), said('lent', 'el libro', 'Ana'), said('gave_back', 'el libro', 'Ana')]
    expect(loansOf(notes, []).open).toMatchObject([{ direction: 'lent' }])
    expect(things(loansOf([said('lent', 'la escalera', 'Carlos'), said('lent', 'escalera', 'Carlos')], []))).toHaveLength(1)
    const again = [said('lent', 'la escalera', 'Carlos'), said('returned', 'la escalera', 'Carlos'), said('lent', 'la escalera', 'Carlos')]
    expect(things(loansOf(again, []))).toHaveLength(1)
  })

  test('knows the other names that a person gave', () => {
    const notes = [said('lent', 'la escalera', 'Charly'), said('lent', 'la perforadora', 'Ana'), said('returned', 'el taladro', 'Ana')]
    const aliases = [{ kind: 'person', alias: 'charly', name: 'Carlos Pérez' }, { kind: 'thing', alias: 'Perforadora', name: 'taladro' }] as const
    expect(things(loansOf(notes, ['Carlos Gómez'], [...aliases]))).toEqual(['la escalera · Carlos Pérez'])
  })
})

describe('in the API', () => {
  let api: Api
  let db: PrismaClient
  beforeAll(async () => {
    api = await startApi({}, { FLAG_FACT_READING: 'on' })
    db = connect(inject('databaseUrl'))
  })
  beforeEach(() => void (api.clock.now = START))
  afterAll(async () => {
    await api.close()
    await db.$disconnect()
  })
  const write = async (person: Person, text: string, more: object = {}) => {
    api.clock.now = plusMinutes(api.clock.now, 1)
    const { status, body } = await person.call('POST', '/memories', { text, language: 'es', ...more })
    expect(status).toBe(201)
    await api.jobs.drain()
    return body
  }
  const loans = async (person: Person, spaceId?: string) => {
    const { status, body } = await person.call('GET', `/loans${spaceId ? `?spaceId=${spaceId}` : ''}`)
    expect(status).toBe(200)
    return body
  }
  const things = (body: { open: { thing: string; person: string | null }[] }) => body.open.map(({ thing, person }) => `${thing} · ${person}`)

  test('the three notes leave the drill, without any AI', async () => {
    const ana = await api.signIn()
    const first = await write(ana, 'Presté la escalera a Carlos')
    const drill = await write(ana, 'Le presté mi taladro')
    expect(things(await loans(ana))).toEqual(['la escalera · Carlos', 'mi taladro · Carlos'])
    const back = await write(ana, 'Carlos devolvió la escalera')
    const left = await loans(ana)
    expect(left).toMatchObject({ open: [{ thing: 'mi taladro', person: 'Carlos', direction: 'lent', certain: false, memoryId: drill.id }], questions: [] })

    // Confirming who it is makes it certain. The words stay.
    const confirmed = await ana.call('POST', `/memories/${drill.id}/facts/${left.open[0].factId}/confirm`, { person: 'Carlos' })
    expect(confirmed.body).toMatchObject({ text: 'Le presté mi taladro', facts: [{ value: 'mi taladro · Carlos', status: 'confirmed', loan: { person: 'Carlos' } }] })
    expect((await loans(ana)).open).toMatchObject([{ certain: true }])

    // Deleting that it came back, or changing it, is enough to correct the list.
    await ana.call('PATCH', `/memories/${back.id}`, { text: 'Carlos devolvió la carpa', updatedAt: back.updatedAt })
    await api.jobs.drain()
    expect(await loans(ana)).toMatchObject({ open: [{ thing: 'la escalera' }, { thing: 'mi taladro' }], questions: [{ about: 'not_found', thing: 'la carpa' }] })
    await ana.call('DELETE', `/memories/${first.id}`)
    expect(things(await loans(ana))).toEqual(['mi taladro · Carlos'])
  })

  test('what a person put right is not proposed again as it was', async () => {
    const ana = await api.signIn()
    await write(ana, 'Cumpleaños', { person: 'Carlos Pérez' })
    await write(ana, 'Dentista', { person: 'Carlos Gómez' })
    const note = await write(ana, 'Presté la escalera a Carlos')
    const { questions } = await loans(ana)
    expect(questions).toMatchObject([{ about: 'person', person: 'Carlos', options: ['Carlos Gómez', 'Carlos Pérez'].sort((a, b) => questions[0].options.indexOf(a) - questions[0].options.indexOf(b)) }])
    const url = `/memories/${note.id}/facts/${questions[0].factId}/confirm`
    expect((await ana.call('POST', url, { value: 'x' })).status).toBe(400)
    expect((await ana.call('POST', url, { person: 'Carlos Gómez' })).status).toBe(200)
    await db.job.create({ data: { kind: 'memory.read', key: note.id, payload: { memoryId: note.id }, userId: ana.user.id, runAt: START } })
    await api.jobs.drain()
    expect(await loans(ana)).toMatchObject({ open: [{ person: 'Carlos Gómez', certain: true }], questions: [] })
    expect(await db.memoryFact.count({ where: { memoryId: note.id } })).toBe(1)
    // With other words, what was confirmed of the old ones is not a loan any more.
    await ana.call('PATCH', `/memories/${note.id}`, { text: 'Vendí la escalera', updatedAt: note.updatedAt })
    await api.jobs.drain()
    expect((await loans(ana)).open).toEqual([])
  })

  test('says nothing of what the person can not see', async () => {
    const [ana, luis] = [await api.signIn(), await api.signIn()]
    const { id: spaceId } = await db.space.create({ data: { id: randomUUID(), kind: 'household', name: 'Casa' } })
    await db.membership.createMany({ data: [ana, luis].map(({ user }) => ({ spaceId, userId: user.id, role: 'owner' })) })
    await write(ana, 'Presté la escalera a Carlos', { spaceId })
    await write(ana, 'Presté el anillo a Carlos', { spaceId, audience: { visibility: 'private' } })
    // Private, and a namesake: Luis is not asked for someone he knows nothing of.
    await write(ana, 'x', { spaceId, person: 'Carlos Pérez', audience: { visibility: 'private' } })
    await write(ana, 'x', { spaceId, person: 'Carlos Gómez', audience: { visibility: 'private' } })
    expect(await loans(luis, spaceId)).toMatchObject({ open: [{ thing: 'la escalera', person: 'Carlos' }], questions: [] })
    expect((await loans(ana, spaceId)).questions).toHaveLength(2)
    expect(await loans(ana)).toEqual({ open: [], questions: [] })
    const outsider = await api.signIn()
    expect((await outsider.call('GET', `/loans?spaceId=${spaceId}`)).status).toBe(404)

    const alias = await ana.call('POST', '/aliases', { spaceId, kind: 'person', alias: 'Carlos', name: 'Carlos Pérez' })
    expect(alias.status).toBe(200)
    expect((await loans(ana, spaceId)).questions).toEqual([])
    expect((await luis.call('GET', `/aliases?spaceId=${spaceId}`)).body.items).toEqual([])
    expect((await luis.call('DELETE', `/aliases/${alias.body.id}`)).status).toBe(404)
    expect((await ana.call('DELETE', `/aliases/${alias.body.id}`)).status).toBe(204)
    // Leaving takes them away.
    await ana.call('POST', '/aliases', { spaceId, kind: 'person', alias: 'Carlos', name: 'Carlos Pérez' })
    await db.membership.delete({ where: { spaceId_userId: { spaceId, userId: ana.user.id } } })
    expect(await db.alias.count({ where: { spaceId } })).toBe(0)
  })

  test('nobody works for who can no longer change the note, nor with the flag off', async () => {
    const [ana, luis] = [await api.signIn(), await api.signIn()]
    const { id: spaceId } = await db.space.create({ data: { id: randomUUID(), kind: 'household', name: 'Casa' } })
    await db.membership.createMany({ data: [[ana, 'member'], [luis, 'owner']].map(([p, role]) => ({ spaceId, userId: (p as Person).user.id, role: role as string })) })
    const { body: note } = await ana.call('POST', '/memories', { text: 'Presté la escalera a Carlos', language: 'es', spaceId })
    // Before the job runs, she leaves and comes back only to look.
    await api.jobs.drain()
    await db.memoryFact.deleteMany({ where: { memoryId: note.id } })
    await db.membership.update({ where: { spaceId_userId: { spaceId, userId: ana.user.id } }, data: { role: 'viewer' } })
    await db.job.create({ data: { kind: 'memory.read', key: note.id, payload: { memoryId: note.id }, userId: ana.user.id, runAt: START } })
    await api.jobs.drain()
    expect(await db.memoryFact.count({ where: { memoryId: note.id } })).toBe(0)
    expect(await db.job.count({ where: { key: note.id } })).toBe(0)

    const off = await startApi()
    const eva = await off.signIn()
    const { body } = await eva.call('POST', '/memories', { text: 'Presté la escalera a Carlos' })
    expect(await db.job.count({ where: { key: body.id } })).toBe(0)
    await off.close()
  })
})
