import { randomUUID } from 'node:crypto'
import { pino } from 'pino'
import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest'
import { SimulatedAi } from '../src/adapters/ai/simulated.ts'
import { connect, type PrismaClient } from '../src/adapters/persistence/prisma.ts'
import { AiError, FREE } from '../src/application/ai.ts'
import type { AiRequest } from '../src/application/ports.ts'
import { type ChatMessage, type ChatReference, contextOf } from '../src/domain/conversation.ts'
import { type Api, plusMinutes, startApi } from './helpers.ts'

type Person = Awaited<ReturnType<Api['signIn']>>
type Answer = object | string
let db: PrismaClient
beforeAll(() => void (db = connect(inject('databaseUrl'))))
afterAll(() => db.$disconnect())

const final = (text: string, kind = 'answer', sources: string[] = []) => ({ text, kind, sources })
/** What goes in the last message of the person. */
const lastOf = ({ messages }: AiRequest) => JSON.parse(messages.findLast(({ role }) => role === 'user')!.text.split('\n')[0]!)
const said = ({ messages }: AiRequest) => messages.slice(0, messages.findLastIndex(({ role }) => role === 'user')).map(({ role, text }) => `${role}: ${text}`)
const results = ({ messages }: AiRequest) => messages.slice(messages.findLastIndex(({ role }) => role === 'assistant') + 1).flatMap((one) => (one.role === 'tool' ? [JSON.parse(one.text)] : []))

async function start(reply: (request: AiRequest) => Answer = () => final('Hecho'), env: Record<string, string> = {}, lines?: string[]) {
  const ai = new SimulatedAi(reply as never, { input: 0.1, cached: 0.01, output: 0.5 })
  const logger = lines && pino({ level: 'info' }, { write: (line: string) => void lines.push(line) })
  const api = await startApi({ ai }, { FLAG_AGENT: 'on', FLAG_HOUSEHOLDS: 'on', FLAG_COMPANIES: 'on', AI_MONTHLY_BUDGET_USD: '1000', ...env }, logger)
  const ana = await api.signIn()
  const say = async (text: string, { id = randomUUID(), person = ana, spaceId }: { id?: string; person?: Person; spaceId?: string } = {}) => {
    // Each message, a second after the last one.
    api.clock.now = new Date(api.clock.now.getTime() + 1_000)
    return api.conversations.say('app', { id, principal: { userId: person.user.id, spaceId }, text, language: 'es', timeZone: 'America/La_Paz' })
  }
  const list = (person: Person = ana, spaceId?: string) => api.conversations.list({ userId: person.user.id, spaceId }, 'app', 50)
  const save = async (text: string, more: object = {}, person: Person = ana) => (await person.call('POST', '/memories', { text, language: 'es', ...more })).body.id as string
  return { api, ai, ana, say, list, save }
}
const search = (query: string) => ({ calls: [['search_memories', { query }]] })

describe('to follow a conversation', () => {
  test('the tyres: what was said is understood, and the numbers are not of the AI', async () => {
    const script = [
      () => ({ calls: [['save_memory', { text: 'Compré llantas a los 85.000 km', item: 'llantas' }]] }),
      () => final('Guardado.', 'done'),
      () => ({ calls: [['save_memory', { text: 'El auto tiene 125.000 km' }]] }),
      () => final('Guardado.', 'done'),
      () => ({ calls: [['calculate', { operation: 'subtract', numbers: [125_000, 85_000] }]] }),
      (request: AiRequest) => final(`Tienen ${results(request)[0].result} km.`, 'answer', lastOf(request).about.map(({ memoryId }: any) => memoryId)),
      () => ({ calls: [['calculate_date', { from: '2027-01-04', months: 2 }]] }),
      (request: AiRequest) => ({ calls: [['create_reminder', { text: 'Revisar las llantas', due: { at: `${results(request)[0].date}T00:00:00-04:00`, hasTime: false } }]] }),
      () => final('Te avisaré el 4 de marzo.', 'done'),
    ]
    let step = 0
    const { api, ai, ana, say } = await start((request) => script[step++]!(request))
    api.clock.now = new Date('2027-01-04T14:00:00Z')
    await say('Compré llantas a los 85.000 km')
    await say('Ahora tengo 125.000')
    expect(await say('¿Cuántos kilómetros tienen?')).toMatchObject({ message: { text: 'Tienen 40000 km.', reply: { kind: 'answer', sources: [{}, {}] } } })
    // The latest first, with their words as they are now.
    expect(lastOf(ai.requests[4]!).about.map(({ text }: any) => text)).toEqual(['El auto tiene 125.000 km', 'Compré llantas a los 85.000 km'])
    expect(said(ai.requests[4]!)).toEqual(['user: Compré llantas a los 85.000 km', 'assistant: Guardado.', 'user: Ahora tengo 125.000', 'assistant: Guardado.'])
    await say('Recuérdame revisarlas en dos meses')
    const tasks = await db.memory.findMany({ where: { userId: ana.user.id, isTask: true } })
    expect(tasks.map(({ text }) => text)).toEqual(['Revisar las llantas'])
    await api.close()
  })

  test('only a little goes with each message, and nothing of long ago', async () => {
    const { api, ai, say } = await start((request) => final(`${said(request).length}`, 'question'), { CHAT_CONTEXT_MESSAGES: '4', CHAT_CONTEXT_MINUTES: '30' })
    const texts = []
    for (let i = 0; i < 4; i++) texts.push(((await say(`Ocúpate de la cosa ${i} ${'x'.repeat(900)}`)) as any).message.text)
    expect(texts).toEqual(['0', '2', '4', '4'])
    expect(Math.max(...said(ai.requests.at(-1)!).map((text) => text.length))).toBeLessThan(520)
    api.clock.now = plusMinutes(api.clock.now, 31)
    expect(await say('Ocúpate de eso')).toMatchObject({ message: { text: '0' } })
    await api.close()
  })

  test('the same message is answered once, also if it comes twice at the same time', async () => {
    const { api, ai, ana, say } = await start(() => final('¿Cuál?', 'question'))
    const id = randomUUID()
    const both = await Promise.all([say('Cambia la cita', { id }), say('Cambia la cita', { id })])
    expect(both.map(({ status }) => status).sort()).toEqual(['answered', 'busy'])
    expect(await say('Cambia la cita', { id })).toMatchObject({ status: 'answered', message: { text: '¿Cuál?', replyTo: id } })
    expect(ai.requests).toHaveLength(1)
    await expect(say('Otra cosa', { id })).rejects.toMatchObject({ code: 'conflict' })
    // Nor is it of someone else.
    const luis = await api.signIn()
    await expect(say('Cambia la cita', { id, person: luis })).rejects.toMatchObject({ code: 'conflict' })
    expect(await db.chatMessage.count({ where: { conversation: { userId: ana.user.id } } })).toBe(2)
    await api.close()
  })

  test('one that nobody ended answering can be answered later', async () => {
    const { api, ana, say } = await start(() => final('¿Cuál?', 'question'))
    const id = randomUUID()
    const conversation = await db.conversation.create({ data: { userId: ana.user.id, spaceId: ana.user.id, channel: 'app', createdAt: api.clock.now } })
    await db.chatMessage.create({ data: { id, conversationId: conversation.id, author: 'person', text: 'Cambia la cita', at: api.clock.now, claimedUntil: plusMinutes(api.clock.now, 1) } })
    expect(await say('Cambia la cita', { id })).toEqual({ status: 'busy' })
    api.clock.now = plusMinutes(api.clock.now, 2)
    expect(await say('Cambia la cita', { id })).toMatchObject({ status: 'answered' })
    await api.close()
  })
})

describe('what is no longer theirs does not come back', () => {
  const tells = (request: AiRequest) => {
    const [found] = results(request)
    if (!found) return search('wifi')
    return found.results?.length ? final(`Es ${found.results[0].text}`, 'answer', [found.results[0].memoryId]) : final('No hay nada', 'not_found')
  }

  test('a memory that is deleted takes what was said of it', async () => {
    const { api, ai, ana, say, list, save } = await start(tells)
    const id = await save('clave wifi Sol1234')
    await say('Dime qué hay sobre el wifi')
    await say('Anota: clave wifi Luna99')
    expect((await list()).map(({ text }) => text).join()).toContain('Sol1234')
    await ana.call('DELETE', `/memories/${id}`)
    const [asked, answered] = await list()
    expect(asked).toMatchObject({ text: 'Dime qué hay sobre el wifi', isErased: false })
    expect(answered).toMatchObject({ text: '', isErased: true, reply: null })
    // Not only hidden.
    expect(JSON.stringify(await db.chatMessage.findMany({ where: { conversation: { userId: ana.user.id } } }))).not.toContain('Sol1234')
    await say('¿Y cuál era y para qué?')
    expect(JSON.stringify(ai.requests.at(-1)!.messages)).not.toContain('Sol1234')
    await api.close()
  })

  test('one that changed is read again, and what was said before is not repeated to the AI', async () => {
    const { api, ai, ana, say, save } = await start(tells)
    const id = await save('clave wifi Sol1234')
    await say('Dime qué hay sobre el wifi')
    const { body } = await ana.call('GET', `/memories/${id}`)
    api.clock.now = plusMinutes(api.clock.now, 1)
    expect((await ana.call('PATCH', `/memories/${id}`, { updatedAt: body.updatedAt, text: 'clave wifi Mar5678' })).status).toBe(200)
    await say('¿Y ahora cuál es y desde cuándo?')
    const first = ai.requests[2]!
    expect(lastOf(first).about).toMatchObject([{ memoryId: id, text: 'clave wifi Mar5678' }])
    expect(JSON.stringify(first.messages)).not.toContain('Sol1234')
    await api.close()
  })

  test('nothing of a household gets into a company, nor into the personal space', async () => {
    const { api, ai, ana, say, list, save } = await start(tells)
    const home = (await ana.call('POST', '/spaces', { kind: 'household', name: 'Casa' })).body.id
    const shop = (await ana.call('POST', '/spaces', { kind: 'organization', name: 'Tienda' })).body.id
    await save('clave wifi Sol1234', { spaceId: home })
    expect(await say('Dime qué hay sobre el wifi', { spaceId: home })).toMatchObject({ message: { text: expect.stringContaining('Sol1234') } })
    for (const spaceId of [shop, undefined]) {
      const from = ai.requests.length
      expect(await say('¿Y cuál era y para qué?', { spaceId })).toMatchObject({ message: { text: 'No hay nada' } })
      expect(JSON.stringify(ai.requests.slice(from).map(({ messages }) => messages))).not.toContain('Sol1234')
      expect(await list(ana, spaceId)).toHaveLength(2)
    }
    await api.close()
  })

  test('who can not see it any more, or left, does not read it in the conversation either', async () => {
    const { api, ai, ana, say, list, save } = await start(tells)
    const home = (await ana.call('POST', '/spaces', { kind: 'household', name: 'Casa' })).body.id
    const luis = await api.signIn()
    await db.membership.create({ data: { spaceId: home, userId: luis.user.id, role: 'member', name: 'Luis' } })
    const id = await save('clave wifi Sol1234', { spaceId: home })
    await say('Dime qué hay sobre el wifi', { spaceId: home, person: luis })
    expect((await list(luis, home))[1]!.text).toContain('Sol1234')
    // Of others, not even with its id.
    expect(await list(ana, home)).toEqual([])

    await db.memory.update({ where: { id }, data: { visibility: 'private' } })
    expect((await list(luis, home))[1]).toMatchObject({ text: '', isErased: true })
    await say('¿Y cuál era y para qué?', { spaceId: home, person: luis })
    expect(JSON.stringify(ai.requests.at(-1)!.messages)).not.toContain('Sol1234')

    await db.membership.delete({ where: { spaceId_userId: { spaceId: home, userId: luis.user.id } } })
    await expect(list(luis, home)).rejects.toMatchObject({ code: 'not_found' })
    await expect(say('Hola', { spaceId: home, person: luis })).rejects.toMatchObject({ code: 'not_found' })
    expect(await db.conversation.count({ where: { userId: luis.user.id } })).toBe(0)
    await api.close()
  })
})

describe('how long it is kept', () => {
  test('until the retention, or until they delete it; what was saved stays', async () => {
    const { api, ana, say, list } = await start(() => final('¿Cuál?', 'question'), { CHAT_RETENTION_DAYS: '10' })
    await say('El pasaporte está en el cajón')
    api.clock.now = plusMinutes(api.clock.now, 9 * 24 * 60)
    await say('Cambia la cita')
    api.clock.now = plusMinutes(api.clock.now, 2 * 24 * 60)
    await say('Cambia la otra cita')
    expect((await list()).map(({ text }) => text)).toEqual(['Cambia la cita', '¿Cuál?', 'Cambia la otra cita', '¿Cuál?'])
    // Nobody says anything else.
    api.clock.now = plusMinutes(api.clock.now, 12 * 24 * 60)
    await api.jobs.drain()
    expect(await db.chatMessage.count({ where: { conversation: { userId: ana.user.id } } })).toBe(0)

    await say('El carnet está en la caja')
    await api.conversations.clear({ userId: ana.user.id }, 'app')
    expect(await list()).toEqual([])
    expect(await db.memory.count({ where: { userId: ana.user.id } })).toBe(2)
    await api.close()
  })

  test('the logs have ids and no words, and without the flag there is nothing', async () => {
    const lines: string[] = []
    const { api, say, save } = await start((request) => (results(request)[0] ? final('Es Sol1234') : search('wifi')), {}, lines)
    await save('clave wifi Sol1234')
    await say('Dime qué hay sobre el wifi')
    expect(lines.join()).toContain('A message was answered')
    expect(lines.join()).not.toMatch(/Sol1234|sobre el wifi/)
    await api.close()
    const off = await start(undefined, { FLAG_AGENT: 'off' })
    await expect(off.say('Hola')).rejects.toMatchObject({ code: 'feature_off' })
    await expect(off.list()).rejects.toMatchObject({ code: 'feature_off' })
    await off.api.close()
  })

  test('without the AI, the message is answered with what can be done', async () => {
    const { api, say, save } = await start(() => { throw new AiError('The AI responded 400', false, FREE) })
    await save('llaves en la caja azul')
    expect(await say('¿llaves?')).toMatchObject({ status: 'answered', message: { text: expect.stringContaining('caja azul'), reply: { kind: 'answer', sources: [{}] } } })
    await api.close()
  })
})

test('the context: what is current, and only its ids if it changed', () => {
  const now = new Date('2027-01-04T14:00:00Z')
  const message = (text: string, minutes: number, references: ChatReference[] = [], isErased = false): ChatMessage & { references: ChatReference[] } => ({
    id: text, author: 'assistant', text, at: plusMinutes(now, -minutes), replyTo: null, isErased, references,
  })
  const about = (memoryId: string, version = now, isShown = true) => ({ memoryId, version, isShown })
  const old = plusMinutes(now, -100)
  const context = contextOf([
    message('viejo', 61, [about('a')]), message('igual', 5, [about('a')]), message('cambió', 4, [about('b', old)]),
    message('se fue', 3, [about('c')]), message('miró otra', 2, [about('d', now, false)]), message('borrado', 1, [], true),
  ], new Map([['a', now], ['b', now], ['d', now]]), { messages: 8, minutes: 60 }, now)
  expect(context).toEqual({ history: [{ from: 'assistant', text: 'igual' }, { from: 'assistant', text: 'miró otra' }], about: ['b', 'a'] })
})

