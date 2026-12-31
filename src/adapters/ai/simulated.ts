import type { AudioType } from '../../domain/document.ts'
import type { AiPrice, AiProvider, AiReply, AiRequest, Transcriber } from '../../application/ports.ts'

/** It calls nobody: it answers what the test says. */
export class SimulatedAi implements AiProvider {
  readonly model = 'simulated'
  readonly requests: AiRequest[] = []

  constructor(
    public answer: (request: AiRequest) => unknown | Promise<unknown>,
    readonly price: AiPrice = { input: 1, cached: 0.1, output: 5 },
  ) {}

  async reply(request: AiRequest): Promise<AiReply> {
    // As it was now: the conversation goes on in the same list.
    this.requests.push({ ...request, messages: [...request.messages] })
    const answer = await this.answer(request)
    // `{ calls: [['tool', args]] }` asks for tools.
    const calls = (answer as { calls?: [string, unknown][] } | null)?.calls?.map(([name, args], index) => ({ id: `call-${this.requests.length}-${index}`, name, args })) ?? []
    const text = calls.length ? '' : typeof answer === 'string' ? answer : JSON.stringify(answer)
    return { text, calls, usage: { inputTokens: 100, cachedTokens: 0, outputTokens: 20 } }
  }
}

export class SimulatedTranscriber implements Transcriber {
  readonly model = 'simulated'
  readonly pricePerMinute = 0.01
  calls = 0

  constructor(public answer: (bytes: Uint8Array) => string | Promise<string>) {}

  async transcribe(bytes: Uint8Array, _contentType: AudioType): Promise<string> {
    this.calls++
    return this.answer(bytes)
  }
}
