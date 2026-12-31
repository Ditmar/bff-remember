import type { AiPrice, AiProvider, AiReply, AiRequest } from '../../application/ports.ts'

/** It calls nobody: it answers what the test says. */
export class SimulatedAi implements AiProvider {
  readonly model = 'simulated'
  readonly requests: AiRequest[] = []

  constructor(
    public answer: (request: AiRequest) => unknown | Promise<unknown>,
    readonly price: AiPrice = { input: 1, cached: 0.1, output: 5 },
  ) {}

  async reply(request: AiRequest): Promise<AiReply> {
    this.requests.push(request)
    const answer = await this.answer(request)
    const text = typeof answer === 'string' ? answer : JSON.stringify(answer)
    return { text, usage: { inputTokens: 100, cachedTokens: 0, outputTokens: 20 } }
  }
}
