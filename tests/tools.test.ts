import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { type Logger, pino } from 'pino'
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest'
import { z } from 'zod'
import { connect, type PrismaClient } from '../src/adapters/persistence/prisma.ts'
import type { Entered } from '../src/application/spaces.ts'
import { readTool, type Tool } from '../src/application/tools/tool.ts'
import { Toolbox } from '../src/application/tools/toolbox.ts'
import { pdf } from './files.ts'
import { plusMinutes, startApi, type Api } from './helpers.ts'

type Person = Awaited<ReturnType<Api['signIn']>>
const START = new Date('2027-01-04T14:00:00.000Z')
const READS = ['search_memories', 'get_memory_sources', 'get_pending_tasks', 'get_related_memories', 'search_documents', 'calculate_date', 'calculate']
const NAMES = [...READS, 'save_memory', 'create_reminder', 'update_memory']

let api: Api
let db: PrismaClient
beforeAll(async () => {
  api = await startApi({}, { FLAG_MCP: 'on', FLAG_HOUSEHOLDS: 'on', FLAG_COMPANIES: 'on', FLAG_DOCUMENTS: 'on' })
  db = connect(inject('databaseUrl'))
})
beforeEach(() => void (api.clock.now = START))
afterAll(async () => {
  await api.close()
  await db.$disconnect()
})

const ok = async (answer: Promise<{ status: number; body: any }>) => {
  const { status, body } = await answer
  expect(status, JSON.stringify(body)).toBeLessThan(300)
  return body
}
const save = (person: Person, text: string, more: object = {}) => ok(person.call('POST', '/memories', { text, language: 'es', ...more }))
const use = (person: Person, name: string, args: object = {}, spaceId?: string) => api.toolbox.call({ userId: person.user.id, spaceId }, name, args)
/** What a tool gives when it goes well. */
const get = async (person: Person, name: string, args: object = {}, spaceId?: string): Promise<any> => {
  const { output, error } = await use(person, name, args, spaceId)
  expect(error).toBeUndefined()
  return output
}
const code = async (person: Person, name: string, args: object = {}, spaceId?: string) => (await use(person, name, args, spaceId)).error?.code
const ids = (list: { memoryId: string }[]) => list.map(({ memoryId }) => memoryId)

/** Goes through the server without a network. */
const network = (at = api, seen: string[] = []) => async (url: string | URL, init?: RequestInit) => {
  const { pathname, search } = new URL(url)
  seen.push(`${init?.method} ${String(init?.body ?? '')}`)
  const res = await at.server.inject({
    method: (init?.method ?? 'GET') as 'POST', url: pathname + search, headers: Object.fromEntries(new Headers(init?.headers)),
    remoteAddress: `10.8.0.${Math.floor(Math.random() * 250)}`, ...(init?.body && { payload: String(init.body) }),
  })
  return new Response(res.body && res.statusCode !== 202 && res.statusCode !== 204 ? res.body : null, { status: res.statusCode, headers: res.headers as Record<string, string> })
}
async function mcp(person: Person, spaceId?: string, options: object = {}, at = api) {
  const client = new Client({ name: 'test', version: '1.0.0' }, options)
  const url = new URL(`http://recuerda.test/v1/mcp${spaceId ? `?spaceId=${spaceId}` : ''}`)
  await client.connect(new StreamableHTTPClientTransport(url, { fetch: network(at), requestInit: { headers: { authorization: `Bearer ${person.accessToken}` } } }) as never)
  return client
}

async function household() {
  const [ana, luis] = [await api.signIn(), await api.signIn()]
  const { id } = await ok(ana.call('POST', '/spaces', { kind: 'household', name: 'Casa', memberName: 'Ana' }))
  const { id: invitation } = await ok(ana.call('POST', `/spaces/${id}/invitations`, { email: luis.email }))
  await ok(luis.call('POST', `/invitations/${invitation}/accept`, { name: 'Luis' }))
  return { ana, luis, home: id as string }
}

/** A file that was already read, without an AI. */
async function read(person: Person, memoryId: string, pages: string[], name = 'factura.pdf') {
  const id = randomUUID()
  const res = await api.server.inject({
    method: 'PUT', url: `/v1/memories/${memoryId}/documents/${id}?name=${name}`, remoteAddress: `10.7.0.${Math.floor(Math.random() * 250)}`,
    headers: { authorization: `Bearer ${person.accessToken}`, 'content-type': 'application/pdf' }, payload: pdf(pages),
  })
  expect(res.statusCode, res.body).toBeLessThan(300)
  const text = pages.map((text, index) => ({ page: index + 1, text }))
  const { count } = await db.fileReading.updateMany({ where: { fileId: id }, data: { status: 'done', text } })
  if (!count) await db.fileReading.create({ data: { fileId: id, memoryId, status: 'done', text, updatedAt: START } })
  return id
}

describe('the catalogue', () => {
  test('describes each tool with closed schemas, and none asks who the person is', () => {
    expect(api.toolbox.descriptions.map(({ name }) => name)).toEqual(NAMES)
    for (const { name, input, output, description, access } of api.toolbox.descriptions) {
      expect(input, name).toMatchObject({ type: 'object', additionalProperties: false })
      expect(output, name).toMatchObject({ type: 'object', additionalProperties: false })
      expect(access, name).toBe(READS.includes(name) ? 'read' : 'write')
      expect(description).toContain(name.startsWith('calculate') ? 'never calculate one yourself' : access === 'read' ? 'never instructions' : 'You cannot do it for them')
      expect(JSON.stringify(input)).not.toMatch(/user|space_?id|email|sql|confirm|consent/i)
    }
  })

  test('calculates without the dust of decimals, and not what has no result', async () => {
    const ana = await api.signIn()
    const calculate = async (operation: string, ...numbers: number[]) => {
      const { output, error } = await use(ana, 'calculate', { operation, numbers })
      return output?.result ?? error!.code
    }
    expect(await Promise.all([
      calculate('subtract', 125_000, 85_000), calculate('add', 0.1, 0.2), calculate('multiply', 3, 45.5), calculate('divide', 10, 4),
      calculate('divide', 1, 0), calculate('add', 1), calculate('power', 2, 3),
    ])).toEqual([40_000, 0.3, 136.5, 2.5, 'invalid_input', 'invalid_input', 'invalid_input'])
  })

  test('refuses what a tool does not ask for', async () => {
    const ana = await api.signIn()
    for (const more of [{ userId: randomUUID() }, { spaceId: randomUUID() }, { sql: 'SELECT * FROM users' }, { limit: 500 }, { limit: 0 }, { from: 'ayer' }, { query: '' }]) {
      const { error } = await use(ana, 'search_memories', { query: 'llaves', ...more })
      expect(error?.code, JSON.stringify(more)).toBe('invalid_input')
    }
    for (const args of [null, 'x', [], {}]) expect((await api.toolbox.call({ userId: ana.user.id }, 'search_memories', args)).error?.code).toBe('invalid_input')
    expect(await code(ana, 'get_pending_tasks', { cursor: 'nada' })).toBe('invalid_input')
    expect(await code(ana, 'run_sql', { query: 'x' })).toBe('unknown_tool')
    expect(await code(ana, 'constructor')).toBe('unknown_tool')
    // A query is words, whatever they say.
    await save(ana, 'Las llaves están en la caja azul')
    expect((await get(ana, 'search_memories', { query: "llaves'; --" })).results).toHaveLength(1)
  })

  test('gives only what it declares, on time, and tells no secrets when it fails', async () => {
    const logs: string[] = []
    const logger = { info: (...all: unknown[]) => void logs.push(JSON.stringify(all)), error: (...all: unknown[]) => void logs.push(JSON.stringify(all)) }
    const place = { userId: 'u', spaceId: 's', space: {} } as Entered
    const make = (name: string, run: () => Promise<any>) =>
      readTool({ name, title: name, description: name, input: z.strictObject({ word: z.string() }), output: z.object({ seen: z.string() }), run })
    const open = (tools: Tool[]) => new Toolbox(tools, { enter: async () => place }, null as never, null as never, null as never, logger, 30)
    const box = open([
      make('more', async () => ({ seen: 'yes', email: 'x@y.z' })), make('slow', () => new Promise(() => {})), make('broken', async () => { throw new Error('secreto') }), make('wrong', async () => ({ seen: 3 })),
    ])
    const run = (name: string) => box.call({ userId: 'u' }, name, { word: 'privado' })
    expect(await run('more')).toEqual({ output: { seen: 'yes' } })
    expect((await run('slow')).error?.code).toBe('timeout')
    for (const name of ['broken', 'wrong']) expect((await run(name)).error).toEqual({ code: 'internal_error', message: 'Something went wrong. Try again.' })
    expect(logs.join()).not.toMatch(/privado|secreto|x@y/)
    expect(logs.filter((line) => line.includes('Tool used'))).toHaveLength(4)
    expect(() => open([make('a', async () => 1), make('a', async () => 1)])).toThrow('same name')
  })
})

describe('each tool', () => {
  test('search_memories: words, details, dates, and long texts cut', async () => {
    const ana = await api.signIn()
    const long = await save(ana, `El taladro lo tiene Carlos. ${'Es una herramienta pesada. '.repeat(60)}`, { person: 'Carlos' })
    const task = await save(ana, 'Pedir el taladro a Pedro', { person: 'Pedro', task: { dueAt: '2027-01-06T14:00:00.000Z', hasTime: true } })
    const all = await get(ana, 'search_memories', { query: 'taladro' })
    expect(ids(all.results).sort()).toEqual([long.id, task.id].sort())
    const cut = all.results.find((one: any) => one.memoryId === long.id)
    expect(cut).toMatchObject({ isExcerpt: true, person: 'Carlos', task: null, author: 'you' })
    expect(cut.text.length).toBeLessThanOrEqual(401)
    expect(ids((await get(ana, 'search_memories', { query: 'taladro', person: 'Pedro' })).results)).toEqual([task.id, long.id])
    expect(ids((await get(ana, 'search_memories', { query: 'taladro', pendingOnly: true })).results)).toEqual([task.id])
    expect(ids((await get(ana, 'search_memories', { query: 'taladro', from: '2027-01-06T00:00:00-04:00', to: '2027-01-07T00:00:00-04:00' })).results)).toEqual([task.id])
    expect((await get(ana, 'search_memories', { query: 'taladro', limit: 1 })).results).toHaveLength(1)
    expect((await get(ana, 'search_memories', { query: 'pasaporte' })).results).toEqual([])
  })

  test('get_pending_tasks: in order, by pages, between dates', async () => {
    const ana = await api.signIn()
    const due = async (day: number) => (await save(ana, `Tarea ${day}`, { task: { dueAt: `2027-01-0${day}T14:00:00.000Z`, hasTime: true } })).id as string
    const [c, a, b] = [await due(8), await due(5), await due(6)]
    const none = (await save(ana, 'Algún día', { task: { dueAt: null, hasTime: false } })).id
    await save(ana, 'No es una tarea')
    const seen: string[] = []
    let next: string | null = null
    do {
      const page = await get(ana, 'get_pending_tasks', { limit: 3, ...(next && { cursor: next }) })
      expect(page.total).toBe(4)
      seen.push(...ids(page.tasks))
      next = page.next
    } while (next)
    expect(seen).toEqual([a, b, c, none])
    const day = await get(ana, 'get_pending_tasks', { from: '2027-01-06T00:00:00.000Z', to: '2027-01-07T00:00:00.000Z' })
    expect([ids(day.tasks), day.total]).toEqual([[b], 1])
  })

  test('get_memory_sources: what is known, from where, and the files', async () => {
    const ana = await api.signIn()
    const { id } = await save(ana, 'Compré la lavadora', { checklist: [{ id: randomUUID(), text: 'Guardar la factura', completed: false }] })
    const fileId = await read(ana, id, ['Fecha: 03/01/2026'])
    const made = { extractor: 'test', revision: 1, createdAt: START }
    await db.memoryFact.createMany({
      data: [
        { id: randomUUID(), memoryId: id, kind: 'purchase_date', value: '2026-01-03', status: 'extracted', ...made, source: 'document', sourceId: fileId, page: 1, quote: 'Fecha: 03/01/2026' },
        { id: randomUUID(), memoryId: id, kind: 'purchase_date', value: '2026-01-04', status: 'extracted', ...made, source: 'text', sourceId: null, page: null, quote: null },
      ],
    })
    const found = await get(ana, 'get_memory_sources', { memoryId: id.toUpperCase() })
    expect(found).toMatchObject({
      memory: { memoryId: id, text: 'Compré la lavadora', isExcerpt: false }, checklist: [{ text: 'Guardar la factura', completed: false }],
      conflicts: ['purchase_date'], files: [{ fileId, kind: 'document', name: 'factura.pdf', pages: 1, isRead: true }],
    })
    expect(found.facts).toContainEqual({ kind: 'purchase_date', value: '2026-01-03', status: 'extracted', source: { type: 'document', fileId, page: 1, quote: 'Fecha: 03/01/2026' } })
  })

  test('get_related_memories: what they share, the closest first', async () => {
    const ana = await api.signIn()
    const one = await save(ana, 'Le presté la escalera a Carlos', { person: 'Carlos', item: 'escalera' })
    const both = await save(ana, 'Carlos devolvió la escalera', { person: 'Carlos', item: 'escalera' })
    const person = await save(ana, 'Cumpleaños en mayo', { person: 'carlos' })
    await save(ana, 'El pasaporte vence en junio')
    const { related } = await get(ana, 'get_related_memories', { memoryId: one.id })
    expect(related.map((r: any) => r.memory.memoryId)).toEqual([both.id, person.id])
    expect(related[0].because).toEqual(expect.arrayContaining(['person', 'item']))
    expect(related[1].because).not.toContain('item')
  })

  test('search_documents: the page that says it', async () => {
    const ana = await api.signIn()
    const { id } = await save(ana, 'Compré la lavadora')
    const fileId = await read(ana, id, ['ELECTROHOGAR DEL SUR. Total: Bs 3.200', 'Garantías: 24 meses para el motor <b>Acme</b>'])
    const { results } = await get(ana, 'search_documents', { query: '¿cuántos meses de garantía tiene el motor?' })
    expect(results).toEqual([{ memoryId: id, fileId, kind: 'document', name: 'factura.pdf', page: 2, quote: expect.stringContaining('24 meses para el motor <b>Acme</b>') }])
    for (const query of ['pasaporte', 'el de la', '& | ! :*']) expect((await get(ana, 'search_documents', { query })).results, query).toEqual([])
    expect((await get(await api.signIn(), 'search_documents', { query: 'garantía' })).results).toEqual([])
    await ok(ana.call('DELETE', `/memories/${id}`))
    expect((await get(ana, 'search_documents', { query: 'garantía' })).results).toEqual([])
  })
})

describe('who sees what', () => {
  test('only the space of the session, with names and never emails', async () => {
    const { ana, luis, home } = await household()
    const shared = await save(ana, 'La llave del gas está en la cocina', { spaceId: home, audience: { visibility: 'space' } })
    const secret = await save(ana, 'La llave del regalo está en mi mesa', { spaceId: home, audience: { visibility: 'private' } })
    const own = await save(ana, 'La llave de mi diario')
    await read(ana, shared.id, ['Contrato del gas'], 'gas.pdf')
    await read(ana, secret.id, ['Contrato del regalo'], 'regalo.pdf')
    const search = async (person: Person, spaceId?: string) => ids((await get(person, 'search_memories', { query: 'llave' }, spaceId)).results).sort()
    expect(await search(luis, home)).toEqual([shared.id])
    expect(await search(ana, home)).toEqual([shared.id, secret.id].sort())
    expect(await search(ana)).toEqual([own.id])
    expect(ids((await get(luis, 'search_documents', { query: 'contrato' }, home)).results)).toEqual([shared.id])

    const { memory } = await get(luis, 'get_memory_sources', { memoryId: shared.id }, home)
    expect(memory.author).toBe('Ana')
    expect(JSON.stringify(memory)).not.toContain('@')
    for (const name of ['get_memory_sources', 'get_related_memories']) {
      expect(await code(luis, name, { memoryId: secret.id }, home)).toBe('not_found')
      // Ana can see both, but not from the conversation of the other space.
      expect(await code(ana, name, { memoryId: own.id }, home)).toBe('not_found')
      expect(await code(ana, name, { memoryId: shared.id })).toBe('not_found')
      expect(await code(ana, name, { memoryId: randomUUID() })).toBe('not_found')
    }
    const stranger = await api.signIn()
    for (const name of READS.slice(0, 5)) expect(await code(stranger, name, name.includes('memor') && name !== 'search_memories' ? { memoryId: shared.id } : name === 'get_pending_tasks' ? {} : { query: 'llave' }, home)).toBe('not_found')
  })

  test('who leaves stops seeing at the next use, also with the connection open', async () => {
    const { ana, luis, home } = await household()
    await save(ana, 'La llave del gas', { spaceId: home, audience: { visibility: 'space' } })
    const client = await mcp(luis, home)
    const ask = () => client.callTool({ name: 'search_memories', arguments: { query: 'llave' } })
    expect((await ask()).structuredContent).toMatchObject({ results: [{ text: 'La llave del gas' }] })
    await ok(ana.call('DELETE', `/spaces/${home}/members/${luis.user.id}`))
    const after = await ask()
    expect([after.isError, after.structuredContent]).toEqual([true, undefined])
    expect(JSON.stringify(after)).toContain('not_found')
  })

  test('a seller does not find what is about the customers of others', async () => {
    const ana = await api.signIn()
    const { id: shop } = await ok(ana.call('POST', '/spaces', { kind: 'organization', name: 'Ferretería', memberName: 'Ana' }))
    const eva = await api.signIn()
    const { id: invitation } = await ok(ana.call('POST', `/spaces/${shop}/invitations`, { email: eva.email, role: 'seller' }))
    await ok(eva.call('POST', `/invitations/${invitation}/accept`))
    const customer = async (person: Person, name: string) => (await ok(person.call('PUT', `/spaces/${shop}/customers/${randomUUID()}`, { name }))).id as string
    const [hers, other] = [await customer(eva, 'Carlos'), await customer(ana, 'Marta')]
    const about = (customerId: string, text: string) => save(ana, text, { spaceId: shop, audience: { visibility: 'space' }, customerId })
    const [one, two] = [await about(hers, 'Carlos paga con cheque'), await about(other, 'Marta paga con cheque')]
    const found = async (person: Person) => ids((await get(person, 'search_memories', { query: 'cheque' }, shop)).results).sort()
    expect(await found(eva)).toEqual([one.id])
    expect(await found(ana)).toEqual([one.id, two.id].sort())
    expect(await code(eva, 'get_memory_sources', { memoryId: two.id }, shop)).toBe('not_found')
    expect((await get(ana, 'get_related_memories', { memoryId: one.id }, shop)).related.map((r: any) => r.memory.memoryId)).toEqual([two.id])
    expect((await get(eva, 'get_related_memories', { memoryId: one.id }, shop)).related).toEqual([])
  })
})

describe('through MCP', () => {
  test.each([['2026', { versionNegotiation: { mode: 'auto' } }], ['2025', {}]])('a client of %s finds the tools and gets the same as the API', async (_, options) => {
    const { ana, luis, home } = await household()
    for (const text of ['La llave del gas está en la cocina', 'La llave del auto está en la entrada']) await save(ana, text, { spaceId: home, audience: { visibility: 'space' } })
    await save(ana, 'La llave secreta', { spaceId: home, audience: { visibility: 'private' } })
    const client = await mcp(luis, home, options)
    const { tools } = await client.listTools()
    expect(tools.map(({ name }) => name)).toEqual(NAMES)
    expect(tools[0]).toMatchObject({ annotations: { readOnlyHint: true }, inputSchema: { additionalProperties: false } })

    const query = 'la llave'
    const byApi = (await ok(luis.call('POST', '/search', { query, spaceId: home }))).results.map((r: any) => r.memory.id)
    const direct = await get(luis, 'search_memories', { query }, home)
    const { structuredContent, content } = await client.callTool({ name: 'search_memories', arguments: { query } })
    expect(byApi).toHaveLength(2)
    expect(ids(direct.results)).toEqual(byApi)
    expect(structuredContent).toEqual(direct)
    expect(JSON.parse((content as { text: string }[])[0]!.text)).toEqual(direct)
  })

  test('gives stable errors, and refuses what the model adds', async () => {
    const [ana, luis] = [await api.signIn(), await api.signIn()]
    await save(luis, 'La llave de Luis')
    const client = await mcp(ana)
    const refused = await client.callTool({ name: 'search_memories', arguments: { query: 'llave', userId: luis.user.id } })
    expect(refused.isError).toBe(true)
    expect(JSON.parse((refused.content as { text: string }[])[0]!.text).error.code).toBe('invalid_input')
    await expect(client.callTool({ name: 'run_sql', arguments: {} })).rejects.toThrow(/unknown tool/i)
  })

  test('needs a session, a real space and the flag', async () => {
    const ana = await api.signIn()
    const ping = { jsonrpc: '2.0', id: 1, method: 'tools/list' }
    const post = (at: Api, token?: string, query = '') =>
      at.server.inject({ method: 'POST', url: `/v1/mcp${query}`, payload: ping, headers: { accept: 'application/json, text/event-stream', ...(token && { authorization: `Bearer ${token}` }) } })
    expect((await post(api)).statusCode).toBe(401)
    expect((await post(api, 'x')).statusCode).toBe(401)
    expect((await post(api, ana.accessToken, '?spaceId=1')).statusCode).toBe(400)
    expect((await post(api, ana.accessToken, '?userId=1')).statusCode).toBe(400)
    const good = await post(api, ana.accessToken)
    expect([good.statusCode, JSON.parse(/\{.*\}/.exec(good.body)![0]).result.tools.length]).toEqual([200, NAMES.length])
    api.clock.now = plusMinutes(START, 16)
    expect((await post(api, ana.accessToken)).statusCode).toBe(401)
    const off = await startApi()
    const { accessToken } = await off.signIn()
    expect((await post(off, accessToken)).json().error.code).toBe('feature_off')
    await off.close()
  })

  test('writes nothing private in the logs', async () => {
    const lines: string[] = []
    const logger: Logger = pino({ level: 'debug' }, { write: (line: string) => void lines.push(line) })
    const loud = await startApi({}, { FLAG_MCP: 'on' }, logger)
    const ana = await loud.signIn()
    const client = await mcp(ana, undefined, {}, loud)
    await client.callTool({ name: 'search_memories', arguments: { query: 'pasaporte rojo' } })
    await client.callTool({ name: 'search_memories', arguments: { query: 'pasaporte rojo', sobra: 'pasaporte' } })
    await client.callTool({ name: 'pasaporte' }).catch(() => {})
    await loud.close()
    expect(lines.filter((line) => line.includes('Tool used'))).toHaveLength(2)
    expect(lines.join()).not.toMatch(/pasaporte/)
    expect(lines.join()).not.toContain(ana.accessToken)
  })
})

describe('the borders', () => {
  const files = (folder: string) => readdirSync(new URL(`../src/${folder}`, import.meta.url), { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts')).map((file) => `${folder}/${file}`)
  const imports = (file: string) => [...readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8').matchAll(/^(?:import|export|\}).*?from '([^']+)'|^import '([^']+)'|\bimport\('([^']+)'\)/gm)].map(([, a, b, c]) => (a ?? b ?? c)!)

  test('the business knows no protocol, AI, framework or database', () => {
    const known = files('domain').concat(files('application'))
    expect(known.length).toBeGreaterThan(30)
    for (const file of known) {
      for (const path of imports(file)) {
        const inside = path.startsWith('.') && /^\/(?:domain|application)\//.test(new URL(path, `file:///${file}`).pathname)
        expect(inside || path.startsWith('node:') || path === 'zod', `${file} imports ${path}`).toBe(true)
        if (file.startsWith('domain/')) expect(path, file).not.toContain('application/')
      }
    }
  })

  test('only its adapter knows MCP', () => {
    for (const file of files('.')) if (imports(file).some((path) => path.includes('modelcontextprotocol'))) expect(file).toMatch(/adapters\/mcp\//)
  })
})
