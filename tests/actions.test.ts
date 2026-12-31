import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test, vi } from 'vitest'
import { PrismaMemories } from '../src/adapters/persistence/prisma-memories.ts'
import { connect, type PrismaClient } from '../src/adapters/persistence/prisma.ts'
import { plusMinutes, startApi, type Api } from './helpers.ts'

type Person = Awaited<ReturnType<Api['signIn']>>
const START = new Date('2027-01-04T14:00:00.000Z')

let api: Api
let db: PrismaClient
beforeAll(async () => {
  api = await startApi({}, { FLAG_HOUSEHOLDS: 'on', FLAG_MCP: 'on' })
  db = connect(inject('databaseUrl'))
})
beforeEach(() => {
  api.clock.now = START
  vi.restoreAllMocks()
})
afterAll(async () => {
  await api.close()
  await db.$disconnect()
})

const ok = async (answer: Promise<{ status: number; body: any }>) => {
  const { status, body } = await answer
  expect(status, JSON.stringify(body)).toBeLessThan(300)
  return body
}
const use = (person: Person, name: string, args: object, { spaceId, key = randomUUID() }: { spaceId?: string; key?: string } = {}) =>
  api.toolbox.call({ userId: person.user.id, spaceId }, name, args, { key, origin: 'test' })
const does = async (...all: Parameters<typeof use>): Promise<any> => {
  const { output, error } = await use(...all)
  expect(error).toBeUndefined()
  return output
}
const memories = async (person: Person, spaceId?: string) => (await ok(person.call('GET', `/memories${spaceId ? `?spaceId=${spaceId}` : ''}`))).items as any[]
const look = (person: Person, id: string) => ok(person.call('GET', `/actions/${id}`))
const confirm = async (person: Person, id: string, fingerprint?: string) =>
  person.call('POST', `/actions/${id}/confirm`, { fingerprint: fingerprint ?? (await look(person, id)).fingerprint })
const household = async () => {
  const [ana, luis] = [await api.signIn(), await api.signIn()]
  const { id: home } = await ok(ana.call('POST', '/spaces', { kind: 'household', name: 'Casa', memberName: 'Ana' }))
  const { id } = await ok(ana.call('POST', `/spaces/${home}/invitations`, { email: luis.email }))
  await ok(luis.call('POST', `/invitations/${id}/accept`, { name: 'Luis' }))
  return { ana, luis, home: home as string }
}
const note = (person: Person, text = 'Llamar a Carlos', more: object = {}) =>
  ok(person.call('POST', '/memories', { text, language: 'es', task: { dueAt: '2027-01-06T14:00:00.000Z', hasTime: true }, ...more }))

describe('what is done at once', () => {
  test('to save something of their own, with its list and details', async () => {
    const ana = await api.signIn()
    const { status, memory, proposal } = await does(ana, 'save_memory', { text: 'Comprar para el asado', checklist: ['carne', 'carbón'], person: 'Pedro', language: 'es' })
    expect([status, proposal, memory.text, memory.author]).toEqual(['done', null, 'Comprar para el asado', 'you'])
    const [saved] = await memories(ana)
    expect(saved).toMatchObject({ id: memory.memoryId, person: 'Pedro', checklist: [{ text: 'carne', completedAt: null }, { text: 'carbón' }] })
  })

  test('a reminder, with the time of the person or for all the day', async () => {
    const ana = await api.signIn()
    const at = async (at: string, hasTime: boolean) => (await does(ana, 'create_reminder', { text: 'Pagar la luz', due: { at, hasTime } })).memory.task
    expect(await at('2027-01-06T09:00:00-04:00', true)).toEqual({ dueAt: '2027-01-06T13:00:00.000Z', hasTime: true, completedAt: null })
    expect(await at('2027-01-06T09:00:00-04:00', false)).toEqual({ dueAt: '2027-01-07T03:59:59.999Z', hasTime: false, completedAt: null })
    // Today is not over yet.
    expect((await at('2027-01-04T00:00:00-04:00', false)).dueAt).toBe('2027-01-05T03:59:59.999Z')
    const wrong = async (at: string) => (await use(ana, 'create_reminder', { text: 'x', due: { at, hasTime: true } })).error?.code
    expect(await wrong('2027-01-04T09:00:00-04:00')).toBe('past_date')
    expect(await wrong('2027-01-06T09:00:00Z')).toBe('invalid_input')
    expect(await wrong('mañana')).toBe('invalid_input')
  })

  test('to mark as done, and to undo it', async () => {
    const ana = await api.signIn()
    const { id } = await note(ana)
    expect((await does(ana, 'update_memory', { memoryId: id, completed: true })).memory.task.completedAt).toBe(START.toISOString())
    expect((await does(ana, 'update_memory', { memoryId: id, completed: false })).memory.task.completedAt).toBeNull()
    const { id: plain } = await note(ana, 'x', { task: null })
    expect((await use(ana, 'update_memory', { memoryId: plain, completed: true })).error?.code).toBe('not_a_task')
    for (const wrong of [{}, { completed: true, text: 'y' }]) expect((await use(ana, 'update_memory', { memoryId: id, ...wrong })).error?.code).toBe('invalid_input')
  })

  test('in a household, only what nobody else will see', async () => {
    const { ana, luis, home } = await household()
    const { status } = await does(ana, 'save_memory', { text: 'El regalo de Luis', visibility: 'private' }, { spaceId: home })
    expect(status).toBe('done')
    expect([(await memories(ana, home)).length, (await memories(luis, home)).length]).toEqual([1, 0])
  })
})

describe('what the person has to accept', () => {
  test('to show something to others: nothing is saved until they say yes', async () => {
    const { ana, luis, home } = await household()
    const asked = await does(ana, 'save_memory', { text: 'La llave del gas está en la cocina' }, { spaceId: home })
    expect(asked).toMatchObject({ status: 'needs_confirmation', memory: null, proposal: { why: ['shared'], before: null, after: { text: 'La llave del gas está en la cocina', visibility: 'space' } } })
    expect(await memories(luis, home)).toEqual([])
    const { status, body } = await confirm(ana, asked.actionId)
    expect([status, body.status, body.proposal]).toEqual([200, 'done', null])
    expect((await memories(luis, home)).map(({ id }) => id)).toEqual([body.memoryId])
  })

  test('to replace something: they see how it was and how it will be', async () => {
    const ana = await api.signIn()
    const { id } = await note(ana)
    const { actionId, proposal } = await does(ana, 'update_memory', { memoryId: id, text: 'Llamar a Marta', person: 'Marta', due: { at: '2027-01-08T10:00:00-04:00', hasTime: true } })
    expect(proposal).toMatchObject({ why: ['replaces'], before: { text: 'Llamar a Carlos', person: null }, after: { text: 'Llamar a Marta', person: 'Marta', task: { dueAt: '2027-01-08T14:00:00.000Z' } } })
    expect((await memories(ana))[0].text).toBe('Llamar a Carlos')
    expect((await confirm(ana, actionId)).body.status).toBe('done')
    expect((await memories(ana))[0]).toMatchObject({ id, text: 'Llamar a Marta', person: 'Marta', task: { dueAt: '2027-01-08T14:00:00.000Z' } })
    expect((await use(ana, 'update_memory', { memoryId: id, text: 'Llamar a Marta' })).error?.code).toBe('invalid_input')
    const { proposal: noDate } = await does(ana, 'update_memory', { memoryId: id, due: null })
    expect(noDate.after.task).toEqual({ dueAt: null, hasTime: false })
  })

  test('the AI has no way to say yes', async () => {
    const { ana, home } = await household()
    const args = { text: 'La clave del wifi' }
    for (const more of [{ confirmed: true }, { confirm: true }, { status: 'accepted' }, { why: [] }]) {
      expect((await use(ana, 'save_memory', { ...args, ...more }, { spaceId: home })).error?.code).toBe('invalid_input')
    }
    expect(api.toolbox.descriptions.filter(({ name }) => /confirm|accept|delete|send|share|move/.test(name))).toEqual([])
    // Asking again, with the same key, is not a yes.
    const key = randomUUID()
    const first = await does(ana, 'save_memory', args, { spaceId: home, key })
    expect(await does(ana, 'save_memory', args, { spaceId: home, key })).toEqual(first)
    expect(await memories(ana, home)).toEqual([])
  })

  test('cancelled, late, altered or of someone else: nothing is written', async () => {
    const { ana, luis, home } = await household()
    const ask = async (key = randomUUID()) => [(await does(ana, 'save_memory', { text: 'x' }, { spaceId: home, key })).actionId as string, key] as const
    const [cancelled, key] = await ask()
    const { fingerprint } = await look(ana, cancelled)
    expect((await luis.call('GET', `/actions/${cancelled}`)).status).toBe(404)
    expect((await confirm(luis, cancelled, fingerprint)).status).toBe(404)
    expect((await luis.call('POST', `/actions/${cancelled}/cancel`)).status).toBe(404)
    for (let i = 0; i < 2; i++) expect((await ok(ana.call('POST', `/actions/${cancelled}/cancel`))).status).toBe('cancelled')
    expect((await confirm(ana, cancelled)).body.error.code).toBe('cancelled')
    expect((await use(ana, 'save_memory', { text: 'x' }, { spaceId: home, key })).error?.code).toBe('cancelled')

    const [altered] = await ask()
    expect((await confirm(ana, altered, fingerprint)).body.error.code).toBe('conflict')
    const [late] = await ask()
    api.clock.now = plusMinutes(START, 10)
    expect((await look(ana, late)).status).toBe('expired')
    const refused = await confirm(ana, late)
    expect([refused.status, refused.body.error.code]).toEqual([410, 'expired'])
    expect(await memories(ana, home)).toEqual([])
  })

  test('what changed since it was shown is not replaced', async () => {
    const ana = await api.signIn()
    const { id } = await note(ana)
    const { actionId } = await does(ana, 'update_memory', { memoryId: id, text: 'Llamar a Marta' })
    api.clock.now = plusMinutes(START, 1)
    await ok(ana.call('PATCH', `/memories/${id}`, { text: 'Llamar a Eva', updatedAt: START.toISOString() }))
    expect((await confirm(ana, actionId)).body.error.code).toBe('conflict')
    expect(await look(ana, actionId)).toMatchObject({ status: 'failed', error: 'conflict', proposal: null })
    expect((await memories(ana))[0].text).toBe('Llamar a Eva')
  })

  test('what they can do is looked at again when they accept', async () => {
    const { ana, luis, home } = await household()
    const [first, second] = [await does(luis, 'save_memory', { text: 'x' }, { spaceId: home }), await does(luis, 'save_memory', { text: 'y' }, { spaceId: home })]
    await ok(ana.call('PATCH', `/spaces/${home}/members/${luis.user.id}`, { role: 'viewer' }))
    expect((await confirm(luis, first.actionId)).body.error.code).toBe('forbidden')
    expect((await use(luis, 'save_memory', { text: 'z' }, { spaceId: home })).error?.code).toBe('forbidden')
    await ok(ana.call('DELETE', `/spaces/${home}/members/${luis.user.id}`))
    expect((await confirm(luis, second.actionId)).body.error.code).toBe('not_found')
    expect(await memories(ana, home)).toEqual([])
  })

  test('nobody changes what they can not see, or is of another space', async () => {
    const { ana, luis, home } = await household()
    const hidden = await note(ana, 'secreto', { spaceId: home, audience: { visibility: 'private' } })
    const own = await note(ana)
    for (const args of [{ text: 'y' }, { completed: true }]) {
      expect((await use(luis, 'update_memory', { memoryId: hidden.id, ...args }, { spaceId: home })).error?.code).toBe('not_found')
      expect((await use(ana, 'update_memory', { memoryId: own.id, ...args }, { spaceId: home })).error?.code).toBe('not_found')
    }
  })
})

describe('only once', () => {
  test('the same request, five times at the same time, saves one', async () => {
    const ana = await api.signIn()
    const key = randomUUID()
    const all = await Promise.all(Array.from({ length: 5 }, () => does(ana, 'save_memory', { text: 'Una vez' }, { key })))
    expect(new Set(all.map((one) => JSON.stringify(one))).size).toBe(1)
    expect(await memories(ana)).toHaveLength(1)
    expect((await use(ana, 'save_memory', { text: 'Otra cosa' }, { key })).error?.code).toBe('conflict')
    expect((await use(ana, 'create_reminder', { text: 'Una vez', due: { at: '2027-01-06T09:00:00-04:00', hasTime: true } }, { key })).error?.code).toBe('conflict')
    // Someone else can use the same key.
    expect((await does(await api.signIn(), 'save_memory', { text: 'Una vez' }, { key })).status).toBe('done')
    // Deleted by the person, trying again does not bring it back.
    await ok(ana.call('DELETE', `/memories/${all[0].memory.memoryId}`))
    expect(await does(ana, 'save_memory', { text: 'Una vez' }, { key })).toMatchObject({ status: 'done', memory: null })
    expect(await memories(ana)).toEqual([])
  })

  test('said yes five times at the same time, it is changed once', async () => {
    const ana = await api.signIn()
    const { id } = await note(ana)
    const { actionId } = await does(ana, 'update_memory', { memoryId: id, text: 'Llamar a Marta' })
    const { fingerprint } = await look(ana, actionId)
    const edit = vi.spyOn(PrismaMemories.prototype, 'save')
    const all = await Promise.all(Array.from({ length: 5 }, () => confirm(ana, actionId, fingerprint)))
    expect(all.map(({ status, body }) => [status, body.status])).toEqual(Array(5).fill([200, 'done']))
    expect(edit).toHaveBeenCalledTimes(1)
  })

  test('yes and no at the same time: one of them wins, and the memory agrees', async () => {
    const { ana, home } = await household()
    const { actionId } = await does(ana, 'save_memory', { text: 'x' }, { spaceId: home })
    const { fingerprint } = await look(ana, actionId)
    await Promise.all([confirm(ana, actionId, fingerprint), ana.call('POST', `/actions/${actionId}/cancel`)])
    const { status } = await look(ana, actionId)
    expect(['done', 'cancelled']).toContain(status)
    expect(await memories(ana, home)).toHaveLength(status === 'done' ? 1 : 0)
  })

  test('if the database fails, the same key goes on from there', async () => {
    const ana = await api.signIn()
    const key = randomUUID()
    vi.spyOn(PrismaMemories.prototype, 'create').mockRejectedValueOnce(new Error('down'))
    expect((await use(ana, 'save_memory', { text: 'Una vez' }, { key })).error?.code).toBe('internal_error')
    expect(await memories(ana)).toEqual([])
    expect((await does(ana, 'save_memory', { text: 'Una vez' }, { key })).status).toBe('done')
    expect(await memories(ana)).toHaveLength(1)
  })

  test.each(['save_memory', 'update_memory'])('%s: if the server stops after writing and before saying so, it is not done twice', async (name) => {
    const ana = await api.signIn()
    const { id } = await note(ana)
    const key = randomUUID()
    const args = name === 'save_memory' ? { text: 'Una vez' } : { memoryId: id, text: 'Una vez' }
    let { actionId, status } = await does(ana, name, args, { key })
    api.clock.now = plusMinutes(START, 1)
    if (status !== 'done') await ok(confirm(ana, actionId))
    // As it was a moment before the end.
    await db.action.update({ where: { id: actionId }, data: { status: 'accepted', args, memoryId: null, finishedAt: null, claimedUntil: null } })
    api.clock.now = plusMinutes(START, 2)
    ;({ status } = await does(ana, name, args, { key }))
    expect(status).toBe('done')
    const all = await memories(ana)
    expect(all.filter(({ text }) => text === 'Una vez')).toHaveLength(1)
    expect(all).toHaveLength(name === 'save_memory' ? 2 : 1)
  })
})

describe('the record', () => {
  test('says who asked for what and how it ended, without the words', async () => {
    const { ana, luis, home } = await household()
    const waits = await does(ana, 'save_memory', { text: 'palabra secreta' }, { spaceId: home })
    await does(ana, 'save_memory', { text: 'palabra secreta' })
    const { items } = await ok(ana.call('GET', '/actions'))
    expect(items.map((one: any) => [one.tool, one.origin, one.status, one.needsConfirmation]).sort()).toEqual([['save_memory', 'test', 'done', false], ['save_memory', 'test', 'proposed', true]])
    expect((await ok(luis.call('GET', '/actions'))).items).toEqual([])
    const rows = async () => JSON.stringify(await db.action.findMany({ where: { userId: ana.user.id }, orderBy: { status: 'asc' } }))
    expect((await rows()).match(/palabra secreta/g)).toHaveLength(2)
    // Nobody answers: its words go, and so does the job.
    api.clock.now = plusMinutes(START, 21)
    await api.jobs.drain()
    expect(await rows()).not.toContain('secreta')
    expect(await db.action.findUnique({ where: { id: waits.actionId } })).toMatchObject({ status: 'expired', args: null, proposal: null })
    expect(await db.job.count({ where: { kind: 'close_action', userId: ana.user.id } })).toBe(0)
  })

  test('through MCP, writing needs a key, and the same one is the same request', async () => {
    const ana = await api.signIn()
    const call = async (args: object) => {
      const res = await api.server.inject({
        method: 'POST', url: '/v1/mcp', remoteAddress: '10.6.0.1',
        headers: { accept: 'application/json, text/event-stream', authorization: `Bearer ${ana.accessToken}` },
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'save_memory', arguments: args } },
      })
      return JSON.parse(/\{.*\}/.exec(res.body)![0]).result
    }
    expect((await call({ text: 'x' })).content[0].text).toContain('requestKey')
    const requestKey = randomUUID()
    const [one, two] = [await call({ text: 'x', requestKey }), await call({ text: 'x', requestKey })]
    expect(one.structuredContent.status).toBe('done')
    expect(two.structuredContent).toEqual(one.structuredContent)
    expect(await memories(ana)).toHaveLength(1)
    expect((await ok(ana.call('GET', '/actions'))).items[0].origin).toBe('mcp')
  })
})
