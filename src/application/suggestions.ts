import type { Memory } from '../domain/memory.ts'
import { suggest, type Suggestions } from '../domain/suggestions.ts'
import type { Flags } from './flags.ts'
import { errorType, type Intents } from './intents.ts'
import type { Logger, PhoneNumbers } from './ports.ts'

/** What the app can offer after saving a note. Nothing of it is stored. */
export class Suggester {
  constructor(
    private readonly flags: Pick<Flags, 'isOn'>,
    private readonly intents: Intents,
    private readonly phones: PhoneNumbers,
    private readonly logger: Logger,
  ) {}

  /**
   * Null while the flag is off, if something fails, or if the text that was sent
   * isn't the saved one: a retry with corrections, that the app sends as an edit.
   * It never fails, because the note is already saved. `region` is the one of the phone.
   */
  async propose(memory: Memory, sentText: string, region: string | undefined): Promise<Suggestions | null> {
    try {
      if (!(await this.flags.isOn('suggestions')) || memory.text !== sentText) return null
      const classification = await this.intents.read(memory.text, memory.language)
      return classification && suggest(memory.id, classification, (phone) => this.phones.toE164(phone, region))
    } catch (err) {
      // Only the type: the message and the stack may have words of the note.
      this.logger.error({ error: errorType(err) }, 'Could not make suggestions for a note')
      return null
    }
  }
}
