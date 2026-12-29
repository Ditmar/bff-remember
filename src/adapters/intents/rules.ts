import type { IntentClassifier } from '../../application/ports.ts'
import { classify, RULES_VERSION, type Classification } from '../../domain/intents/classify.ts'
import type { Language } from '../../domain/language.ts'

/** The rules of the domain: no network, vector or artifact. */
export class RuleClassifier implements IntentClassifier {
  readonly version = RULES_VERSION

  async classify(text: string, language: Language | null): Promise<Classification> {
    return classify(text, language)
  }
}
