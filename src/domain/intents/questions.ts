import {
  ACCENTED_QUESTIONS, AFTER_MAYBE_QUESTION_ES, ASKS, AUXILIARIES_EN, BEFORE_QUESTION, CONDITIONALS, MAYBE_QUESTION_EN,
  MAYBE_QUESTION_ES, NEGATIONS, QUESTION_WORDS, REMINDERS_AFTER_NEGATION, STARTS_QUESTION_EN, SUBJECTS_EN,
} from './lexicon.ts'
import { find, has, isSign, isWord, type Span, type Token } from './text.ts'

/** With its signs or, as in dictation, without them. In both languages. */
export function isQuestion(tokens: Token[], sentence: Span): boolean {
  if (find(tokens, sentence, (token) => isSign(token, '¿?')) !== -1) return true
  let index = find(tokens, sentence, isWord)
  if (index === -1) return false
  if (has(ASKS, tokens[index])) {
    // "Dime cuál es", "tell me what": not "recuérdame comprar".
    const asked = [index + 1, index + 2].find((position) => position < sentence.to && asksAt(tokens, position))
    return asked !== undefined
  }
  // "¿Y a quién…?", "at what number"
  for (let skipped = 0; skipped < 2 && has(BEFORE_QUESTION, tokens[index]) && !asksAt(tokens, index); skipped++) index += 1
  if (index >= sentence.to) return false
  // "Qué comprar: leche y pan" is the title of a list.
  const isTitle = has(TITLE_WORDS, tokens[index]) && (tokens[index + 1]?.plain === 'to' || /[aei]r$/.test(tokens[index + 1]?.plain ?? ''))
  if (isTitle && find(tokens, { from: index, to: sentence.to }, (token) => isSign(token, ':')) !== -1) return false
  return asksAt(tokens, index)
}
const TITLE_WORDS: ReadonlySet<string> = new Set(['que', 'what', 'quien', 'who'])

function asksAt(tokens: Token[], index: number): boolean {
  const token = tokens[index]
  const next = tokens[index + 1]
  if (!isWord(token)) return false
  if (ACCENTED_QUESTIONS.has(token.lower) || QUESTION_WORDS.has(token.plain)) return true
  // "Que no se me olvide", but "que me faltaba comprar".
  if (token.plain === 'que') return isWord(next) && !NEGATIONS.has(next.plain)
  if (MAYBE_QUESTION_ES.has(token.plain)) return has(AFTER_MAYBE_QUESTION_ES, next)
  // "When is it", but "when I get home".
  if (MAYBE_QUESTION_EN.has(token.plain)) return has(AUXILIARIES_EN, next)
  if (STARTS_QUESTION_EN.has(token.plain)) return true
  // "Do I have", but "do the laundry" and "have to buy".
  return AUXILIARIES_EN.has(token.plain) && has(SUBJECTS_EN, next) && !(token.plain === 'do' && has(DO_THINGS, next))
}
const DO_THINGS: ReadonlySet<string> = new Set(['the', 'my', 'your', 'his', 'her', 'our', 'their', 'it', 'this', 'that'])

/** Is this word a "no" that really denies? Not "no olvidar", "si no contesta" nor "factura No. 12". */
export function denies(tokens: Token[], index: number): boolean {
  if (!has(NEGATIONS, tokens[index])) return false
  if (has(CONDITIONALS, tokens[index - 1])) return false
  if (isSign(tokens[index + 1], '.') && tokens[index + 2]?.kind === 'number') return false
  if (['never', 'nunca', 'jamas'].includes(tokens[index]!.plain)) return true
  return ![1, 2, 3].some((offset) => has(REMINDERS_AFTER_NEGATION, tokens[index + offset]))
}
