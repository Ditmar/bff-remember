import { readChecklist } from './checklist.ts'
import { readContact } from './contact.ts'
import type { RuleLanguage } from './lexicon.ts'
import type { Range } from '../highlight.ts'
import type { Language } from '../language.ts'
import { sentencesOf, tokenize, type Token } from './text.ts'

export type Intent = 'CREATE_CONTACT' | 'CREATE_CHECKLIST' | 'GENERAL_MEMORY'

/** The exact words of the note: `text === note.slice(start, end)`. */
export interface Entity extends Range {
  type: 'person' | 'phone' | 'item'
  text: string
}

/** Why the rules chose that. It never has words of the note, so it can be counted. */
export type Reason =
  | 'contact' | 'checklist' | 'question' | 'negation' | 'reference' | 'single-item' | 'nothing'
  | 'language' | 'empty' | 'several-phones' | 'several-people' | 'no-name' | 'weak-evidence' | 'several-intents'
  | 'unclear-list'

export interface Classification {
  /** Null when it isn't clear: nothing is proposed. */
  intent: Intent | null
  reason: Reason
  /** In the order of the text. Only what the proposal needs. */
  entities: Entity[]
  /** The digits of the phone, also when it was dictated in words. */
  phone: string | null
}

/** Changes with any rule that can change a result. */
export const RULES_VERSION = 'rules-4'

const languages: readonly string[] = ['es', 'en'] satisfies RuleLanguage[]

/**
 * What the person may want to do with a note. It uses only its words and its
 * language: no network, no vector, no clock. When in doubt it proposes nothing.
 */
export function classify(text: string, language: Language | null): Classification {
  if (!language || !languages.includes(language)) return without(null, 'language')
  const rules = language as RuleLanguage
  const tokens = tokenize(text)
  const sentences = sentencesOf(tokens)
  if (!sentences.length) return without(null, 'empty')

  const contact = readContact(tokens, sentences, rules)
  const checklist = readChecklist(tokens, sentences, rules)

  if (contact.kind === 'contact') {
    if (checklist.kind === 'checklist') return without(null, 'several-intents')
    const { person, phone } = contact
    const entities = [entity('person', text, tokens, person), entity('phone', text, tokens, phone)]
    return { intent: 'CREATE_CONTACT', reason: 'contact', entities: entities.toSorted((a, b) => a.start - b.start), phone: phone.digits }
  }
  if (checklist.kind === 'checklist') {
    const entities = checklist.items.map((item) => entity('item', text, tokens, item))
    return { intent: 'CREATE_CHECKLIST', reason: 'checklist', entities, phone: null }
  }
  if (contact.kind === 'doubtful') return without(null, contact.reason)
  if (checklist.kind === 'doubtful') return without(null, 'unclear-list')
  return without('GENERAL_MEMORY', contact.reason ?? checklist.reason ?? 'nothing')
}

const without = (intent: 'GENERAL_MEMORY' | null, reason: Reason): Classification => ({ intent, reason, entities: [], phone: null })

function entity(type: Entity['type'], text: string, tokens: Token[], { from, to }: { from: number; to: number }): Entity {
  const { start } = tokens[from]!
  const { end } = tokens[to - 1]!
  return { type, text: text.slice(start, end), start, end }
}
