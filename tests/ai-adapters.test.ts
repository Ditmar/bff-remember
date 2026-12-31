import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { AnthropicAi } from '../src/adapters/ai/anthropic.ts'
import { OpenAi } from '../src/adapters/ai/openai.ts'
import type { AiError } from '../src/application/ai.ts'
import type { AiMessage, AiProvider, AiRequest } from '../src/application/ports.ts'

/*
 * What Recuerda expects of any AI. A new adapter is added to `dialects`, with how its
 * API talks, and has to pass the same tests. Nothing in domain/ or application/ changes.
 */

interface Said { text?: string; calls?: { id: string; name: string; args: object }[]; isCut?: boolean }
interface Dialect {
  make(url: string): AiProvider
  /** What its API answers. 100 tokens of input, 40 of them cached, and 9 of output. */
  says(what: Said): object
  /** What it was told, in the words of these tests. */
  heard(body: any): { instructions: string; turns: string[]; tools: string[]; schema: unknown }
}

const price = { input: 1, cached: 0.1, output: 5 }
const dialects: Record<string, Dialect> = {
  openai: {
    make: (url) => new OpenAi(`${url}/v1/chat/completions`, 'key', 'm', price),
    says: ({ text = null, calls = [], isCut }: any) => ({
      choices: [{
        finish_reason: isCut ? 'length' : calls.length ? 'tool_calls' : 'stop',
        message: { content: text, ...(calls.length && { tool_calls: calls.map(({ id, name, args }: any) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } })) }) },
      }],
      usage: { prompt_tokens: 100, completion_tokens: 9, prompt_tokens_details: { cached_tokens: 40 } },
    }),
    heard: ({ messages: [system, ...rest], tools = [], response_format }) => ({
      instructions: system.content,
      turns: rest.flatMap((m: any) => [
        ...(m.content && m.role !== 'tool' ? [`${m.role}: ${m.content}`] : []),
        ...(m.tool_calls ?? []).map((c: any) => `asks ${c.id} ${c.function.name} ${c.function.arguments}`),
        ...(m.role === 'tool' ? [`result ${m.tool_call_id} ${m.content}`] : []),
      ]),
      tools: tools.map((t: any) => `${t.function.name}: ${t.function.description} ${JSON.stringify(t.function.parameters)}`),
      schema: response_format?.json_schema.schema,
    }),
  },
  anthropic: {
    make: (url) => new AnthropicAi('key', 'm', price, url),
    says: ({ text, calls = [], isCut }) => ({
      id: 'msg', type: 'message', role: 'assistant', model: 'm', stop_reason: isCut ? 'max_tokens' : calls.length ? 'tool_use' : 'end_turn',
      content: [...(calls.length ? [{ type: 'thinking', thinking: '', signature: 'signed' }] : []), ...(text ? [{ type: 'text', text }] : []), ...calls.map(({ id, name, args }) => ({ type: 'tool_use', id, name, input: args }))],
      usage: { input_tokens: 50, cache_read_input_tokens: 40, cache_creation_input_tokens: 10, output_tokens: 9 },
    }),
    heard: ({ system, messages, tools = [], output_config }) => ({
      instructions: system,
      turns: messages.flatMap((m: any) => m.content.flatMap((b: any) =>
        b.type === 'text' ? [`${m.role}: ${b.text}`] : b.type === 'tool_use' ? [`asks ${b.id} ${b.name} ${JSON.stringify(b.input)}`] : b.type === 'tool_result' ? [`result ${b.tool_use_id} ${b.content}`] : [])),
      tools: tools.map((t: any) => `${t.name}: ${t.description} ${JSON.stringify(t.input_schema)}`),
      schema: output_config.format?.schema,
    }),
  },
}

let server: Server
let url: string
let bodies: any[] = []
let answer: () => { status?: number; body?: object; delay?: number; headers?: Record<string, string> }
beforeAll(async () => {
  server = createServer((req, res) => {
    let text = ''
    req.on('data', (chunk) => (text += chunk)).on('end', () => {
      bodies.push(JSON.parse(text))
      const { status = 200, body = {}, delay = 0, headers } = answer()
      setTimeout(() => res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body)), delay)
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
beforeEach(() => void (bodies = []))
afterAll(() => server.close())

const schema = { type: 'object', properties: { a: { type: 'number' } }, required: ['a'], additionalProperties: false }
const tools = [{ name: 'look', description: 'Looks', schema }]
const request: AiRequest = { instructions: 'Lee', messages: [{ role: 'user', text: 'nota secreta' }], maxOutputTokens: 100, timeoutMs: 2_000 }

describe.each(Object.entries(dialects))('any AI: %s', (_, { make, says, heard }) => {
  test('answers, with what it cost', async () => {
    answer = () => ({ body: says({ text: '{"a":1}' }) })
    expect(await make(url).reply({ ...request, output: { name: 'x', schema } })).toMatchObject({ text: '{"a":1}', calls: [], usage: { inputTokens: 100, cachedTokens: 40, outputTokens: 9 } })
    expect(heard(bodies[0])).toEqual({ instructions: 'Lee', turns: ['user: nota secreta'], tools: [], schema })
  })

  test('asks for tools, and goes on with their results', async () => {
    const calls = [{ id: 'c1', name: 'look', args: { a: 1 } }, { id: 'c2', name: 'look', args: { a: 2 } }]
    answer = () => ({ body: says({ text: 'Un momento', calls }) })
    const ai = make(url)
    const first = await ai.reply({ ...request, tools })
    expect(first).toMatchObject({ text: 'Un momento', calls })
    answer = () => ({ body: says({ text: 'Ya' }) })
    const messages: AiMessage[] = [
      { role: 'user', text: 'antes' }, { role: 'assistant', text: 'sí', calls: [] }, ...request.messages, { role: 'assistant', ...first },
      { role: 'tool', callId: 'c1', text: 'uno', isError: false }, { role: 'tool', callId: 'c2', text: 'dos', isError: true },
    ]
    expect((await ai.reply({ ...request, tools, messages })).text).toBe('Ya')
    expect(heard(bodies[1])).toEqual({
      instructions: 'Lee', schema: undefined, tools: [`look: Looks ${JSON.stringify(schema)}`],
      turns: ['user: antes', 'assistant: sí', 'user: nota secreta', 'assistant: Un momento', 'asks c1 look {"a":1}', 'asks c2 look {"a":2}', 'result c1 uno', 'result c2 dos'],
    })
    // Without what only its adapter knows, such as after another AI, it is understood too.
    await ai.reply({ ...request, tools, messages: messages.map((message) => (message.role === 'assistant' ? { ...message, native: undefined } : message)) })
    expect(heard(bodies[2]).turns).toEqual(heard(bodies[1]).turns)
  })

  test.each([[500, true], [429, true], [401, false], [400, false]])('says if %i can be tried again, once and without the words', async (status, canRetry) => {
    answer = () => ({ status, body: { error: { message: 'nota secreta' } } })
    const error = await make(url).reply(request).catch((err: AiError) => err)
    expect(error).toMatchObject({ name: 'AiError', canRetry, usage: { inputTokens: 0, outputTokens: 0 } })
    expect(String((error as Error).stack)).not.toContain('secreta')
    expect(bodies).toHaveLength(1)
  })

  test('tells how long the service asks to wait', async () => {
    const waits = []
    for (const headers of [{ 'retry-after': '2' }, { 'retry-after-ms': '150', 'retry-after': '1' }, { 'retry-after': 'Wed, 21 Oct 2026' }, {}] as Record<string, string>[]) {
      answer = () => ({ status: 429, headers })
      waits.push(((await make(url).reply(request).catch((error: AiError) => error)) as AiError).waitMs)
    }
    expect(waits).toEqual([2_000, 150, null, null])
  })

  test('cut short, or without an answer, it is an error that was paid for', async () => {
    for (const said of [{ text: '{"a":', isCut: true }, {}, { calls: [{ id: 'c1', name: 'look', args: {} }], isCut: true }]) {
      answer = () => ({ body: says(said) })
      await expect(make(url).reply(request)).rejects.toMatchObject({ name: 'AiError', canRetry: false, usage: { inputTokens: 100, outputTokens: 9 } })
    }
  })

  test('too late, nobody knows what it cost', async () => {
    answer = () => ({ body: says({ text: 'x' }), delay: 300 })
    await expect(make(url).reply({ ...request, timeoutMs: 50 })).rejects.toMatchObject({ canRetry: true, usage: null })
  })
})

test('Claude gets back what it thought, as it was', async () => {
  const { make, says } = dialects.anthropic!
  answer = () => ({ body: says({ calls: [{ id: 'c1', name: 'look', args: {} }] }) })
  const ai = make(url)
  const first = await ai.reply({ ...request, tools })
  await ai.reply({ ...request, tools, messages: [...request.messages, { role: 'assistant', ...first }, { role: 'tool', callId: 'c1', text: 'x', isError: false }] })
  expect(bodies[1].messages[1].content[0]).toEqual({ type: 'thinking', thinking: '', signature: 'signed' })
})

test('arguments that are not JSON reach the tool as nothing, and it refuses them', async () => {
  const { make, says } = dialects.openai!
  const body = says({ calls: [{ id: 'c1', name: 'look', args: {} }] }) as any
  body.choices[0].message.tool_calls[0].function.arguments = '{"a":'
  answer = () => ({ body })
  expect((await make(url).reply({ ...request, tools })).calls).toEqual([{ id: 'c1', name: 'look', args: null }])
})
