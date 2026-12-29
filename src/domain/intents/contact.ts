import {
  ANSWERS, BUSINESSES, CALLS, CURRENT, DETERMINERS, DISCARDED, FORMER, NUMBER_NOUNS, PHONE_NOUNS, REFERENCES, SAVES, SECRETS,
  type RuleLanguage,
} from './lexicon.ts'
import { findPeople } from './names.ts'
import { findLongNumbers, type LongNumber } from './numbers.ts'
import { denies, isQuestion } from './questions.ts'
import { clausesOf, find, has, hasAny, isSign, isWord, some, type Span, type Token } from './text.ts'

export type ContactReading =
  | { kind: 'contact'; person: Span; phone: LongNumber }
  /** There is a phone, but not enough to know whose it is. */
  | { kind: 'doubtful'; reason: 'several-phones' | 'several-people' | 'no-name' | 'weak-evidence' }
  | { kind: 'none'; reason: 'question' | 'negation' | 'reference' | null }

/** Does the note give the phone of one person? */
export function readContact(tokens: Token[], sentences: Span[], language: RuleLanguage): ContactReading {
  const numbers = findLongNumbers(tokens, language)
  if (!numbers.length) return { kind: 'none', reason: null }

  const phones: { number: LongNumber; sentence: Span; previous: Span | undefined }[] = []
  let discarded: 'question' | 'reference' = 'reference'
  let isReferenceDoubtful = false
  const title = sentences.find((each) => isReferenceTitle(tokens, each))
  for (const number of numbers) {
    const position = sentences.findIndex(({ from, to }) => number.from >= from && number.from < to)
    const sentence = sentences[position]
    if (!sentence) continue
    const previous = sentences[position - 1]
    if (isQuestion(tokens, sentence)) {
      discarded = 'question'
      continue
    }
    const use = useOf(tokens, number, sentence, previous, title)
    if (use === 'phone') phones.push({ number, sentence, previous })
    else if (use === 'doubtful') isReferenceDoubtful = true
  }

  const [phone] = phones
  if (!phone) return isReferenceDoubtful ? doubtful('weak-evidence') : { kind: 'none', reason: discarded }
  if (new Set(phones.map(({ number }) => number.digits)).size > 1) return doubtful('several-phones')

  const { number, sentence, previous } = phone
  const denied = denial(tokens, number, sentence, sentences)
  if (denied) return denied === 'negation' ? { kind: 'none', reason: 'negation' } : doubtful('weak-evidence')

  // "Ana Paz⏎Phone: 7…": the name may be in the line before.
  let place = sentence
  let people = findPeople(tokens, sentence, number, language)
  if (!people.found.length && !people.othersPhone && previous && !isQuestion(tokens, previous) && isOnlyPhone(tokens, sentence, number)) {
    place = previous
    people = findPeople(tokens, previous, number, language)
  }
  if (people.found.length > 1) return doubtful('several-people')
  const [person] = people.found
  if (!person || people.othersPhone) return doubtful('no-name')
  if (number.doubtful) return doubtful('weak-evidence')

  const hasCue = [place, sentence].some((span) => find(tokens, span, isPhoneCue) !== -1)
  const isClose = place !== sentence || areTogether(tokens, person, number)
  return hasCue || isClose ? { kind: 'contact', person, phone: number } : doubtful('weak-evidence')
}

const doubtful = (reason: Extract<ContactReading, { kind: 'doubtful' }>['reason']): ContactReading => ({ kind: 'doubtful', reason })

const isPhoneCue = (token: Token): boolean => hasAny(token, PHONE_NOUNS, NUMBER_NOUNS, CALLS, ANSWERS, SAVES)
/** The bill, but not Bill. */
const isReference = (token: Token): boolean => has(REFERENCES, token) && !(token.plain === 'bill' && token.capital)

/** What the closest word that says it says the number is. */
function useOf(
  tokens: Token[],
  { from, to }: LongNumber,
  sentence: Span,
  previous: Span | undefined,
  title: Span | undefined,
): 'phone' | 'reference' | 'doubtful' {
  // "llamar a Ana por la factura al 7…"
  const isCalled = ['al', 'at', 'on'].includes(tokens[from - 1]?.plain ?? '') && some(tokens, { from: sentence.from, to: from }, CALLS)
  if (isCalled) return 'phone'
  const isBare = find(tokens, { from: sentence.from, to: from }, isWord) === -1
  const start = isBare && previous ? previous.from : sentence.from
  for (let index = from - 1; index >= start; index--) {
    if (isReference(tokens[index]!)) return 'reference'
    if (has(PHONE_NOUNS, tokens[index])) return isOfReference(tokens, index, start) ? 'doubtful' : 'phone'
    if (has(CALLS, tokens[index])) return 'phone'
  }
  const after = find(tokens, { from: to, to: sentence.to }, (token) => isReference(token) || has(PHONE_NOUNS, token))
  if (after === -1) return title && title.from < sentence.from ? 'doubtful' : 'phone'
  if (!isReference(tokens[after]!)) return 'phone'
  // "7… es el código": it says so. "Ana 7… para la reserva": who knows.
  return ['es', 'is'].includes(tokens[to]?.plain ?? '') ? 'reference' : 'doubtful'
}

/** "La contraseña del celular de Ana", "PIN for Ana's phone", "factura del teléfono": not the number of that phone. */
function isOfReference(tokens: Token[], noun: number, start: number): boolean {
  let isLinked = true
  for (let index = noun - 1; index >= start; index--) {
    const token = tokens[index]!
    if (token.kind === 'line' || isSign(token, ',;.')) return false
    if (has(SECRETS, token) || (isLinked && isReference(token))) return true
    isLinked &&= has(DETERMINERS, token) || has(OF, token)
  }
  return false
}
const OF: ReadonlySet<string> = new Set(['de', 'of', 'for'])

/** A line such as "Contraseñas:", that says what the next ones are. */
const isReferenceTitle = (tokens: Token[], line: Span): boolean =>
  tokens[line.to - 1]!.kind === 'line' &&
  some(tokens, line, REFERENCES) &&
  tokens.slice(line.from, line.to).filter(isWord).length <= MAX_TITLE &&
  find(tokens, line, (token) => token.kind === 'number' || has(PHONE_NOUNS, token)) === -1
const MAX_TITLE = 4

/** Is the number denied, removed or an old one? Null if nothing says so. */
function denial(tokens: Token[], number: LongNumber, sentence: Span, sentences: Span[]): 'negation' | 'doubtful' | null {
  const rejects = (token: Token, index: number) => denies(tokens, index) || has(DISCARDED, token)
  const clauses = clausesOf(tokens, sentence)
  const own = clauses.find(({ from, to }) => number.from < to && number.to > from) ?? sentence
  const isOwn = (index: number) => index >= own.from && index < own.to

  // "el que vale es 7…", "ahora es el 7…"
  const before = { from: own.from, to: number.from }
  let lastRejection = -1
  for (let index = own.from; index < own.to; index++) if (rejects(tokens[index]!, index)) lastRejection = index
  const isCurrent = find(tokens, { from: Math.max(own.from, lastRejection + 1), to: number.from }, (token) => has(CURRENT, token)) !== -1
  const isStated = lastRejection === -1 && find(tokens, before, (token) => token.plain === 'es' || token.plain === 'is') !== -1
  if (lastRejection > number.from) return 'negation'
  if (lastRejection !== -1 && !(isCurrent && isTiedToCurrent(tokens, lastRejection, number.from))) return 'negation'
  if (find(tokens, own, (token, index) => has(FORMER, token) && isFormer(tokens, index)) !== -1 && !isCurrent) return 'negation'

  for (const each of sentences) {
    const isSame = each === sentence
    if (isQuestion(tokens, each)) continue
    for (const clause of isSame ? clauses : clausesOf(tokens, each)) {
      if (isSame && isOwn(clause.from)) continue
      const rejection = find(tokens, clause, rejects)
      if (rejection === -1) continue
      const isAboutPhone = has(DISCARDED, tokens[rejection]) || find(tokens, clause, (token) => hasAny(token, PHONE_NOUNS, NUMBER_NOUNS)) !== -1
      const isEarlier = clause.from < number.from
      if (isEarlier && (isCurrent || isStated)) continue
      if (isAboutPhone) return 'negation'
      if (isSame) return 'doubtful'
    }
  }
  return null
}

/** "ya no funciona, ahora es 7…" and not "ya no uso el número nuevo 7…". */
const isTiedToCurrent = (tokens: Token[], rejection: number, number: number): boolean =>
  find(tokens, { from: rejection + 1, to: number }, (token) => token.plain === 'es' || token.plain === 'is') !== -1

/** "era 7…" and "el anterior", but not "fue al médico" nor "used his phone". */
function isFormer(tokens: Token[], index: number): boolean {
  const { plain } = tokens[index]!
  if (plain === 'used') return tokens[index + 1]?.plain === 'to'
  if (plain === 'tenia' || plain === 'era' || plain === 'was') return true
  const isAdjective = !['eran', 'fue', 'were'].includes(plain)
  const [before, after] = [tokens[index - 1], tokens[index + 1]]
  return isAdjective && [before, after].some((token) => has(NUMBER_NOUNS, token) || has(PHONE_NOUNS, token))
}

/** "Teléfono: 7…", "7…", "Su número es 7…": the name has to be somewhere else. */
const isOnlyPhone = (tokens: Token[], sentence: Span, number: LongNumber): boolean =>
  find(tokens, sentence, (token, index) => {
    const isInNumber = index >= number.from && index < number.to
    return isWord(token) && !isInNumber && !isPhoneCue(token) && !has(FILLERS, token)
  }) === -1
const FILLERS: ReadonlySet<string> = new Set(['su', 'el', 'his', 'her', 'the', 'es', 'is', 'de', 'personal', 'nuevo', 'new'])

const BETWEEN: ReadonlySet<string> = new Set(['es', 'is', 'de', 'del', 'el', 'work', 'home', 'casa', 'trabajo', 'personal'])

/** "Ana 7…", "Ana - 7…", "7… Ana", "Ana, la del gimnasio: 7…" */
function areTogether(tokens: Token[], person: Span, number: LongNumber): boolean {
  const between = person.from < number.from ? { from: person.to, to: number.from } : { from: number.to, to: person.from }
  // "Ana (plumber) 7…"
  if (isSign(tokens[between.from], '(') && isSign(tokens[between.to - 1], ')')) return true
  const words = tokens.slice(between.from, between.to).filter(isWord)
  if (words.every((word) => has(BETWEEN, word))) return true
  const describes = words.some(({ plain }) => ['de', 'del', 'from', 'at'].includes(plain)) || words.some((word) => has(BUSINESSES, word))
  return person.from < number.from && describes && words.length <= 6 && isSign(tokens[number.from - 1], ':')
}
