import type { Classification } from '../domain/intents/classify.ts'
import type { Language } from '../domain/language.ts'
import type { IntentClassifier, Logger } from './ports.ts'

/** What can be logged of an error that may have words of a note. */
export const errorType = (err: unknown): string => (err instanceof Error ? err.name : typeof err)

/** What a note may be for. It never fails, so it can't stop a note from being saved. */
export class Intents {
  constructor(
    private readonly classifier: IntentClassifier,
    private readonly logger: Logger,
  ) {}

  /** Null if the classifier failed, which is not the same as `intent: null`: it could not decide. */
  async read(text: string, language: Language | null): Promise<Classification | null> {
    try {
      return await this.classifier.classify(text, language)
    } catch (err) {
      // Only the type: the message and the stack may have words of the note.
      this.logger.error({ error: errorType(err), classifier: this.classifier.version }, 'Could not classify a note')
      return null
    }
  }
}
