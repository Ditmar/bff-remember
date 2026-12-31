import Anthropic from '@anthropic-ai/sdk'
import { AiError, FREE, waitOf } from '../../application/ai.ts'
import type { AiFile, AiMessage, AiPrice, AiProvider, AiReply, AiRequest } from '../../application/ports.ts'

/** Claude, with the Messages API. */
export class AnthropicAi implements AiProvider {
  private readonly client: Anthropic
  /** It thinks before it answers, and that counts as what it writes. */
  readonly thinkingTokens = 2_000

  constructor(
    apiKey: string,
    readonly model: string,
    readonly price: AiPrice,
    baseURL?: string,
  ) {
    // Each try is paid, so only whoever has the budget tries again.
    this.client = new Anthropic({ apiKey, maxRetries: 0, ...(baseURL && { baseURL }) })
  }

  async reply({ instructions, messages, output, tools, maxOutputTokens, timeoutMs }: AiRequest): Promise<AiReply> {
    let message: Anthropic.Message
    try {
      message = await this.client.messages.create(
        {
          model: this.model,
          max_tokens: maxOutputTokens + this.thinkingTokens,
          system: instructions,
          messages: translate(messages),
          output_config: { effort: 'low', ...(output && { format: { type: 'json_schema', schema: output.schema as Record<string, unknown> } }) },
          ...(tools?.length && { tools: tools.map(({ name, description, schema }) => ({ name, description, input_schema: schema as Anthropic.Tool.InputSchema })) }),
        },
        { timeout: timeoutMs },
      )
    } catch (err) {
      // Without its message: it could repeat private text in the logs.
      if (err instanceof Anthropic.APIConnectionError) throw new AiError('The AI did not respond', true)
      if (!(err instanceof Anthropic.APIError)) throw new AiError('The AI did not answer as expected', false)
      const status = Number(err.status)
      throw new AiError(`The AI responded ${status}`, status === 429 || status >= 500, FREE, waitOf(err.headers))
    }
    const { input_tokens, cache_read_input_tokens, cache_creation_input_tokens, output_tokens } = message.usage
    const cachedTokens = cache_read_input_tokens ?? 0
    const usage = { inputTokens: input_tokens + cachedTokens + (cache_creation_input_tokens ?? 0), cachedTokens, outputTokens: output_tokens }
    const text = message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('')
    const calls = message.content.flatMap((block) => (block.type === 'tool_use' ? [{ id: block.id, name: block.name, args: block.input }] : []))
    if (message.stop_reason !== (calls.length ? 'tool_use' : 'end_turn') || (!calls.length && !text)) {
      throw new AiError('The AI did not finish its answer', false, usage)
    }
    // What it thought has to come back untouched.
    return { text, calls, native: message.content, usage }
  }
}

function translate(messages: AiMessage[]): Anthropic.MessageParam[] {
  const all: Anthropic.MessageParam[] = []
  let results: Anthropic.ToolResultBlockParam[] | null = null
  for (const message of messages) {
    if (message.role === 'tool') {
      // Those of the same answer, together.
      if (!results) all.push({ role: 'user', content: (results = []) })
      results.push({ type: 'tool_result', tool_use_id: message.callId, content: message.text, is_error: message.isError })
      continue
    }
    results = null
    if (message.role === 'user') all.push({ role: 'user', content: [...(message.files ?? []).map(partOf), { type: 'text', text: message.text }] })
    else {
      const written: Anthropic.ContentBlockParam[] = [
        ...(message.text ? [{ type: 'text' as const, text: message.text }] : []),
        ...message.calls.map(({ id, name, args }) => ({ type: 'tool_use' as const, id, name, input: args ?? {} })),
      ]
      all.push({ role: 'assistant', content: (message.native as Anthropic.ContentBlockParam[] | undefined) ?? written })
    }
  }
  return all
}

function partOf({ bytes, contentType }: AiFile): Anthropic.ContentBlockParam {
  const data = Buffer.from(bytes).toString('base64')
  return contentType === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: contentType, data } }
    : { type: 'image', source: { type: 'base64', media_type: contentType, data } }
}
