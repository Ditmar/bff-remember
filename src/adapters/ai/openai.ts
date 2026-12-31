import { AiError } from '../../application/ai.ts'
import type { AiPrice, AiProvider, AiReply, AiRequest, AiUsage } from '../../application/ports.ts'

interface Completion {
  choices: { finish_reason: string; message: { content: string | null; refusal?: string | null } }[]
  usage: { prompt_tokens: number; completion_tokens: number; prompt_tokens_details?: { cached_tokens?: number } }
}

const NOTHING: AiUsage = { inputTokens: 0, cachedTokens: 0, outputTokens: 0 }

/** OpenAI, or any other with the same "chat completions" API. */
export class OpenAi implements AiProvider {
  constructor(
    private readonly url: string,
    private readonly apiKey: string,
    readonly model: string,
    readonly price: AiPrice,
  ) {}

  async reply({ instructions, messages, output, maxOutputTokens, timeoutMs }: AiRequest): Promise<AiReply> {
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
          messages: [{ role: 'system', content: instructions }, ...messages.map(({ role, text }) => ({ role, content: text }))],
          ...(output && {
            response_format: { type: 'json_schema', json_schema: { name: output.name, strict: true, schema: output.schema } },
          }),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      // Without the body of an error: it could repeat private text in the logs.
      if (!response.ok) throw new AiError(`The AI responded ${response.status}`, response.status === 429 || response.status >= 500, NOTHING)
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
    if (!choice?.message.content || choice.finish_reason !== 'stop') throw new AiError('The AI did not finish its answer', false, usage)
    return { text: choice.message.content, usage }
  }
}
