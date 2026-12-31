import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, describe, expect, inject, test } from 'vitest'
import { SimulatedAi } from '../src/adapters/ai/simulated.ts'
import { connect, type PrismaClient } from '../src/adapters/persistence/prisma.ts'
import { AiError, FREE } from '../src/application/ai.ts'
import { Chat } from '../src/application/chat.ts'
import type { AiRequest } from '../src/application/ports.ts'
import { buttonsOf, deliveryAfter, readButton } from '../src/domain/channel.ts'
import { type Api, plusMinutes, startApi } from './helpers.ts'

type Person = Awaited<ReturnType<Api['signIn']>>
let db: PrismaClient
let api: Api
beforeAll(() => void (db = connect(inject('databaseUrl'))))
afterEach(() => api.close())
afterAll(() => db.$disconnect())

const final = (text: string, kind = 'answer', sources: string[] = []) => ({ text, kind, sources })
const results = ({ messages }: AiRequest) => messages.slice(messages.findLastIndex(({ role }) => role === 'assistant') + 1).flatMap((one) => (one.role === 'tool' ? [JSON.parse(one.text)] : []))
/** An AI that saves what it is told to note down. */
const saves = (request: AiRequest) => {
  const [done] = results(request)
  if (done) return final(done.status === 'done' ? 'Lo guardé.' : 'Falta que lo aceptes.', 'done')
  return { calls: [['save_memory', { text: request.messages.at(-1)!.text.split('\n')[1]!.replace(/^Anota: /, '') }]] }
}

async function start(reply: (request: AiRequest) => object = saves, env: Record<string, string> = {}) {
  api = await startApi({ ai: new SimulatedAi(reply as never, { input: 0.1, cached: 0.01, output: 0.5 }) }, { FLAG_AGENT: 'on', FLAG_HOUSEHOLDS: 'on', AI_MONTHLY_BUDGET_USD: '1000', ...env })
  const ana = await api.signIn()
  const home = (await ana.call('POST', '/spaces', { kind: 'household', name: 'Casa' })).body.id as string
  return { ana, home }
}
const send = (person: Person, content: object, more: object = {}) => person.call('POST', '/chat/messages', { id: randomUUID(), language: 'es', timeZone: 'America/La_Paz', content, ...more })
const say = (person: Person, text: string, more: object = {}) => send(person, { type: 'text', text }, more)
const read = async (person: Person, spaceId?: string) => (await person.call('GET', `/chat/messages${spaceId ? `?spaceId=${spaceId}` : ''}`)).body.items as any[]
const memories = async (person: Person, spaceId?: string) => ((await person.call('GET', `/memories${spaceId ? `?spaceId=${spaceId}` : ''}`)).body.items as any[]).map(({ text }) => text)

describe('the chat of the app', () => {
  test('says, answers and keeps it, each space apart', async () => {
    const { ana, home } = await start()
    const id = randomUUID()
    const { status, body } = await say(ana, 'El pasaporte está en el cajón azul', { id })
    expect([status, body]).toMatchObject([200, { status: 'answered', message: { author: 'assistant', text: 'Guardado.', replyTo: id, reply: { kind: 'done', actions: [{ status: 'done', buttons: [] }] } } }])
    expect((await say(ana, 'El pasaporte está en el cajón azul', { id })).body).toEqual(body)
    const found = (await say(ana, '¿Dónde está el pasaporte?')).body.message
    expect(found).toMatchObject({ text: expect.stringContaining('cajón azul'), reply: { kind: 'answer', sources: [{ memoryId: body.message.reply.actions[0].memory.id }] } })
    expect((await read(ana)).map(({ author }) => author)).toEqual(['person', 'assistant', 'person', 'assistant'])
    expect(await read(ana, home)).toEqual([])
    const [first, ...rest] = await read(ana)
    expect((await ana.call('GET', `/chat/messages?before=${encodeURIComponent(rest[0].at)}`)).body.items).toEqual([first])

    expect((await ana.call('DELETE', '/chat/messages')).status).toBe(204)
    expect([await read(ana), await memories(ana)]).toEqual([[], ['El pasaporte está en el cajón azul']])
  })

  test('a reminder with the date that the phone read', async () => {
    const { ana } = await start()
    const at = new Date(Math.floor(api.clock.now.getTime() / 60_000) * 60_000 + 24 * 3_600_000).toISOString()
    const { body } = await say(ana, 'Recuérdame llamar a Rosa mañana', { mentioned: { at, hasTime: true } })
    expect(body.message.reply).toMatchObject({ kind: 'done', actions: [{ tool: 'create_reminder', status: 'done', memory: { due: { at, hasTime: true } } }] })
    expect((await ana.call('GET', '/memories?status=pending')).body.items).toMatchObject([{ task: { hasTime: true } }])
  })

  test('refuses what it should not get', async () => {
    const { ana, home } = await start()
    const luis = await api.signIn()
    const wrong = [{ timeZone: 'Marte/Olimpo' }, { language: 'pt' }, { id: 'x' }, { userId: luis.user.id }, { content: { type: 'text', text: ' ' } }, { content: { type: 'text', text: 'x'.repeat(2_001) } }, { content: { type: 'button', button: 'accept:todo' } }, { content: { type: 'photo', file: 'x' } }]
    for (const more of wrong) expect((await say(ana, 'Hola', more)).status, JSON.stringify(more)).toBe(400)
    expect((await say(luis, 'Hola', { spaceId: home })).status).toBe(404)
    expect((await luis.call('GET', `/chat/messages?spaceId=${home}`)).status).toBe(404)
    expect((await api.call('GET', '/chat/messages')).status).toBe(401)
  })

  test('without the flag there is no chat, and what was said can still be deleted', async () => {
    const { ana } = await start(saves, { FLAG_AGENT: 'off' })
    expect((await say(ana, 'Hola')).body.error.code).toBe('feature_off')
    expect((await ana.call('GET', '/chat/messages')).body.error.code).toBe('feature_off')
    expect((await ana.call('DELETE', '/chat/messages')).status).toBe(204)
  })

  test('if the AI is down it says so, and changes nothing', async () => {
    const { ana } = await start(() => { throw new AiError('The AI responded 400', false, FREE) })
    expect((await say(ana, 'Anota: la clave es Sol')).body.message).toMatchObject({ text: expect.stringContaining('No he cambiado nada'), reply: { kind: 'unavailable', actions: [] } })
    expect(await memories(ana)).toEqual([])
  })
})

describe('what waits for the person', () => {
  const ask = async (person: Person, spaceId: string) => (await say(person, 'Anota: la clave del wifi es Sol1234', { spaceId })).body.message.reply.actions[0]
  const press = (person: Person, button: string, spaceId?: string) => send(person, { type: 'button', button }, { spaceId })

  test('is saved when they accept it, once, and the chat shows how it is now', async () => {
    const { ana, home } = await start()
    const action = await ask(ana, home)
    expect(action).toMatchObject({ status: 'proposed', proposal: { why: ['shared'], after: { text: 'la clave del wifi es Sol1234' } }, buttons: [{ choice: 'accept' }, { choice: 'reject' }] })
    expect(await memories(ana, home)).toEqual([])
    const [accept] = action.buttons
    for (let i = 0; i < 2; i++) expect((await press(ana, accept.id, home)).body.message).toMatchObject({ text: 'Listo, ya está guardado.', reply: { kind: 'done' } })
    expect(await memories(ana, home)).toEqual(['la clave del wifi es Sol1234'])
    expect((await read(ana, home))[1].reply.actions).toMatchObject([{ status: 'done', proposal: null, buttons: [], memory: { id: expect.any(String), text: expect.any(String) } }])

    // From then on, the messages tell of that memory.
    const { id: memoryId } = (await read(ana, home))[1].reply.actions[0].memory
    await ana.call('DELETE', `/memories/${memoryId}`)
    expect((await read(ana, home)).map(({ text, isErased }) => [text, isErased])).toEqual([['', true], ['', true]])
  })

  test('nothing changes if they say no, if it is late or if it is not what they saw', async () => {
    const { ana, home } = await start()
    const [, reject] = (await ask(ana, home)).buttons
    expect((await press(ana, reject.id, home)).body.message.text).toBe('De acuerdo, no he cambiado nada.')
    const second = await ask(ana, home)
    const forged = buttonsOf(second.id, 'f'.repeat(64))[0]!.id
    expect((await press(ana, forged, home)).body.error.code).toBe('conflict')
    const luis = await api.signIn()
    expect((await press(luis, second.buttons[0].id)).body.error.code).toBe('not_found')
    api.clock.now = plusMinutes(api.clock.now, 11)
    expect((await press(ana, second.buttons[0].id, home)).body.message).toMatchObject({ text: expect.stringContaining('Ya pasó el tiempo'), reply: { kind: 'refused' } })
    expect((await read(ana, home)).flatMap(({ reply }) => reply?.actions.map(({ status }: any) => status) ?? [])).toEqual(['cancelled', 'expired'])
    expect(await memories(ana, home)).toEqual([])
  })

  test('who lost the permission in between can not', async () => {
    const { ana, home } = await start()
    const luis = await api.signIn()
    await db.membership.create({ data: { spaceId: home, userId: luis.user.id, role: 'member', name: 'Luis' } })
    const { buttons } = await ask(luis, home)
    await db.membership.update({ where: { spaceId_userId: { spaceId: home, userId: luis.user.id } }, data: { role: 'viewer' } })
    expect((await press(luis, buttons[0].id, home)).body.error.code).toBe('forbidden')
    expect(await memories(ana, home)).toEqual([])
  })
})

describe('the contract of the channels', () => {
  test('what a channel can not bring yet is answered, not lost', async () => {
    const { ana } = await start()
    const chat = new Chat(api.conversations, null as never)
    const said = await chat.receive({ id: randomUUID(), channel: 'app', principal: { userId: ana.user.id }, language: 'es', timeZone: 'America/La_Paz', content: { type: 'audio', file: 'x', contentType: 'audio/ogg', name: null } })
    expect(said).toMatchObject({ status: 'answered', message: { text: expect.stringContaining('todavía no puedo'), reply: { kind: 'refused' } } })
  })

  test('buttons bring back what was seen, and nothing else is one', () => {
    const id = randomUUID()
    const [accept, reject] = buttonsOf(id, 'ab12')
    expect([readButton(accept!.id), readButton(reject!.id)]).toEqual([{ choice: 'accept', actionId: id, fingerprint: 'ab12' }, { choice: 'reject', actionId: id, fingerprint: 'ab12' }])
    // The ones of WhatsApp have 256 characters at most.
    expect(buttonsOf(id, 'a'.repeat(64)).every((button) => button.id.length <= 200)).toBe(true)
    for (const other of ['', 'accept', `accept:${id}`, `delete:${id}:ab12`, `accept:${id}:ab12:x`]) expect(readButton(other)).toBeNull()
  })

  test('the state of what was sent never goes back', () => {
    expect((['delivered', 'sent', 'read', 'delivered', 'failed'] as const).reduce<string[]>((all, heard) => [...all, deliveryAfter((all.at(-1) ?? 'sent') as never, heard)], [])).toEqual(['delivered', 'delivered', 'read', 'read', 'read'])
    expect([deliveryAfter('sent', 'failed'), deliveryAfter('failed', 'delivered')]).toEqual(['failed', 'failed'])
  })
})
