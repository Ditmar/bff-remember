import { AiError, FREE } from '../../application/ai.ts'
import type { Transcriber } from '../../application/ports.ts'
import type { AudioType } from '../../domain/document.ts'

const extensions: Record<AudioType, string> = {
  'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/webm': 'webm',
}

export class OpenAiTranscriber implements Transcriber {
  constructor(
    private readonly url: string,
    private readonly apiKey: string,
    readonly model: string,
    readonly pricePerMinute: number,
  ) {}

  async transcribe(bytes: Uint8Array, contentType: AudioType, timeoutMs: number): Promise<string> {
    const form = new FormData()
    form.set('model', this.model)
    // The format is known by the name.
    form.set('file', new Blob([new Uint8Array(bytes)], { type: contentType }), `audio.${extensions[contentType]}`)
    let response: Response
    let body: { text?: unknown }
    try {
      response = await fetch(this.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.apiKey}` },
        body: form,
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!response.ok) throw new AiError(`The transcriber responded ${response.status}`, response.status === 429 || response.status >= 500, FREE)
      body = (await response.json()) as { text?: unknown }
    } catch (err) {
      if (err instanceof AiError) throw err
      throw new AiError('The transcriber did not respond', true)
    }
    if (typeof body.text !== 'string') throw new AiError('The transcriber did not answer as expected', false)
    return body.text
  }
}
