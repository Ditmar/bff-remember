import { AiError, FREE, waitOf } from '../../application/ai.ts'
import type { AiFile, AiMessage, AiPrice, AiProvider, AiReply, AiRequest } from '../../application/ports.ts'

interface Completion {
  choices: { finish_reason: string; message: { content: string | null; refusal?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[]
  usage: { prompt_tokens: number; completion_tokens: number; prompt_tokens_details?: { cached_tokens?: number } }
}

/** OpenAI, or any other with the same "chat completions" API. */
export class OpenAi implements AiProvider {
  constructor(
    private readonly url: string,
    private readonly apiKey: string,
    readonly model: string,
    readonly price: AiPrice,
  ) {}

  async reply({ instructions, messages, output, tools, maxOutputTokens, timeoutMs }: AiRequest): Promise<AiReply> {
    let response: Response
    let body: Completion
    try {
      response = await fetch(this.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: this.model,
          // It is not kept there to be looked at later.
          store: false,
          reasoning_effort: 'none',
          max_completion_tokens: maxOutputTokens,
          messages: [{ role: 'system', content: instructions }, ...messages.map(translate)],
          ...(tools?.length && { tools: tools.map(({ name, description, schema }) => ({ type: 'function', function: { name, description, parameters: schema } })) }),
          ...(output && {
            response_format: { type: 'json_schema', json_schema: { name: output.name, strict: true, schema: output.schema } },
          }),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      // Without the body of an error: it could repeat private text in the logs.
      if (!response.ok) throw new AiError(`The AI responded ${response.status}`, response.status === 429 || response.status >= 500, FREE, waitOf(response.headers))
      body = (await response.json()) as Completion
    } catch (err) {
      if (err instanceof AiError) throw err
      throw new AiError('The AI did not respond', true)
    }
    const usage = {
      inputTokens: body.usage.prompt_tokens,
      cachedTokens: body.usage.prompt_tokens_details?.cached_tokens ?? 0,
      outputTokens: body.usage.completion_tokens,
    }
    const choice = body.choices[0]
    const calls = (choice?.message.tool_calls ?? []).map(({ id, function: { name, arguments: args } }) => ({ id, name, args: parse(args) }))
    if (choice?.finish_reason !== (calls.length ? 'tool_calls' : 'stop') || (!calls.length && !choice.message.content)) {
      throw new AiError('The AI did not finish its answer', false, usage)
    }
    return { text: choice.message.content ?? '', calls, usage }
  }
}

function translate(message: AiMessage): object {
  switch (message.role) {
    case 'user':
      return { role: 'user', content: message.files ? [{ type: 'text', text: message.text }, ...message.files.map(partOf)] : message.text }
    case 'assistant':
      return {
        role: 'assistant', content: message.text || null,
        ...(message.calls.length && {
          tool_calls: message.calls.map(({ id, name, args }) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args ?? {}) } })),
        }),
      }
    case 'tool':
      return { role: 'tool', tool_call_id: message.callId, content: message.text }
  }
}

function parse(args: string): unknown {
  try {
    return JSON.parse(args)
  } catch {
    return null
  }
}

function partOf({ bytes, contentType }: AiFile): object {
  const url = `data:${contentType};base64,${Buffer.from(bytes).toString('base64')}`
  return contentType === 'application/pdf'
    ? { type: 'file', file: { filename: 'document.pdf', file_data: url } }
    : { type: 'image_url', image_url: { url, detail: 'high' } }
}
