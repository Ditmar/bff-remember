import { AMOUNTS, PLACES_WITH_NUMBER, type RuleLanguage } from './lexicon.ts'
import { has, isSign, type Span, type Token } from './text.ts'

/** A number long enough to be a phone, written or dictated. Its tokens include the "+". */
export interface LongNumber extends Span {
  digits: string
  /** Something next to it says that digits are missing or too many. */
  doubtful: boolean
}

const MIN_DIGITS = 7
const MAX_DIGITS = 15

/** Numbers from 7 to 15 digits, except dates and amounts, in the order of the text. */
export function findLongNumbers(tokens: Token[], language: RuleLanguage): LongNumber[] {
  const found: LongNumber[] = []
  for (let index = 0; index < tokens.length; ) {
    const numbers = tokens[index]!.kind === 'number' ? written(tokens, index) : spoken(tokens, index, language)
    if (!numbers) {
      index += 1
      continue
    }
    for (const number of numbers.found) {
      const isLong = number.digits.length >= MIN_DIGITS && number.digits.length <= MAX_DIGITS
      if (isLong && !isAmount(tokens, number)) found.push(number)
    }
    index = numbers.next
  }
  return found
}

interface Reading {
  found: LongNumber[]
  /** Where to go on reading. */
  next: number
}

/** The groups of a number: "(617) 555-0118", "68 31 77 20". */
function written(tokens: Token[], index: number): Reading {
  const alone: Reading = { found: [], next: index + 1 }
  if (!canStart(tokens, index)) return alone
  const size = (position: number) => tokens[position]!.end - tokens[position]!.start
  const groups = [index]
  while (size(groups.at(-1)!) < MIN_DIGITS) {
    const next = nextGroup(tokens, groups.at(-1)!)
    if (next === null) break
    // "5 75732654" isn't one number, but "591 70218846" and "+591 70218846" are.
    if (size(next) >= MIN_DIGITS && !(groups.length === 1 && size(index) <= 3)) break
    groups.push(next)
  }
  const last = groups.at(-1)!
  const next = last + 1
  // "75732654B"
  if (tokens[next]?.kind === 'word' && tokens[next]!.attached) return { found: [], next }
  if (isDate(groups.map((group) => tokens[group]!.lower))) return { found: [], next }

  const half = groups.length / 2
  const sizes = groups.map(size)
  const isTwice = Number.isInteger(half) && sizes.slice(0, half).join() === sizes.slice(half).join()
  if (isTwice && sizes.slice(0, half).reduce((sum, each) => sum + each, 0) >= MIN_DIGITS) {
    return { found: [read(tokens, groups.slice(0, half)), read(tokens, groups.slice(half))], next }
  }
  // "casa 202 555 0147": if the first group is of the house, or of the phone, isn't clear.
  const isCut = groups.length > 1 && tokens[index - 1]?.kind === 'number'
  return { found: [{ ...read(tokens, groups), doubtful: isCut }], next }
}

function canStart(tokens: Token[], index: number): boolean {
  const token = tokens[index]!
  const before = tokens[index - 1]
  if (token.attached && before) {
    if (before.kind === 'word') return false
    // The minutes of 10:30, the decimals of 1,5 and the middle of a code or a date.
    if (isSign(before, ':,/') && tokens[index - 2]?.kind === 'number' && before.attached) return false
    if (isSign(before, '$€£/_=@')) return false
  }
  const isShort = token.end - token.start <= 4
  const label = isSign(before, '.') ? tokens[index - 2] : before
  return !(isShort && has(PLACES_WITH_NUMBER, label))
}

/** The next group of digits, if only spaces and one or two signs of a phone are between them. */
function nextGroup(tokens: Token[], index: number): number | null {
  let next = index + 1
  while (next - index <= 2 && isSign(tokens[next], '-.()–')) {
    // The full stop of a sentence.
    if (tokens[next]!.lower === '.' && !tokens[next + 1]?.attached) return null
    next += 1
  }
  if (tokens[next]?.kind !== 'number') return null
  // "20kg", "10:30", "1,5"
  const [after, last] = [tokens[next + 1], tokens[next + 2]]
  const isPart = isSign(after, ':,/') && last?.kind === 'number' && last.attached
  return after?.attached && (after.kind === 'word' || isPart) ? null : next
}

function read(tokens: Token[], groups: number[]): LongNumber {
  let from = groups[0]!
  const to = groups.at(-1)! + 1
  const inside = tokens.slice(from, to)
  if (isSign(tokens[from - 1], '(') && inside.some((token) => isSign(token, ')'))) from -= 1
  if (isSign(tokens[from - 1], '+') && tokens[from]!.attached) from -= 1
  return { from, to, digits: groups.map((group) => tokens[group]!.lower).join(''), doubtful: false }
}

/** 28-12-2026, 2026.12.28 */
function isDate(groups: string[]): boolean {
  if (groups.length !== 3) return false
  const [day, month, year] = groups[0]!.length === 4 ? groups.toReversed() : groups
  if (day!.length > 2 || month!.length > 2 || !/^(?:19|20)\d\d$/.test(year!)) return false
  const [first, second] = [Number(day), Number(month)]
  return first >= 1 && second >= 1 && Math.max(first, second) <= 31 && Math.min(first, second) <= 12
}

function isAmount(tokens: Token[], { from, to }: Span): boolean {
  const [before, after] = [tokens[from - 1], tokens[to]]
  return isSign(before, '$€£#=') || isSign(after, '$€£%') || has(AMOUNTS, after) || ['bs', 'usd', 'eur'].includes(before?.plain ?? '')
}

const list = (words: string, first = 0): [string, number][] => words.split(' ').map((word, index) => [word, index + first])
const byTens = (words: string): [string, number][] => list(words, 2).map(([word, ten]) => [word, ten * 10])

const spokenWords: Record<RuleLanguage, Record<'units' | 'teens' | 'tens' | 'hundreds', Map<string, number>>> = {
  es: {
    units: new Map(list('cero uno dos tres cuatro cinco seis siete ocho nueve')),
    teens: new Map([
      ...list('diez once doce trece catorce quince dieciseis diecisiete dieciocho diecinueve veinte veintiuno veintidos', 10),
      ...list('veintitres veinticuatro veinticinco veintiseis veintisiete veintiocho veintinueve', 23),
    ]),
    tens: new Map(byTens('veinte treinta cuarenta cincuenta sesenta setenta ochenta noventa').slice(1)),
    hundreds: new Map([
      ['cien', 100], ['ciento', 100], ['doscientos', 200], ['trescientos', 300], ['cuatrocientos', 400], ['quinientos', 500],
      ['seiscientos', 600], ['setecientos', 700], ['ochocientos', 800], ['novecientos', 900],
    ]),
  },
  en: {
    units: new Map([...list('zero one two three four five six seven eight nine'), ['oh', 0], ['o', 0]]),
    teens: new Map(list('ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen', 10)),
    tens: new Map(byTens('twenty thirty forty fifty sixty seventy eighty ninety')),
    hundreds: new Map(),
  },
}
const REPEATED = new Map([['doble', 2], ['double', 2], ['triple', 3]])
const LARGE = new Set(['mil', 'millon', 'millones', 'thousand', 'million', 'hundred'])

/** "siete cero cuatro…", "setenta y dos treinta y cinco…", "oh seven seven double oh…" */
function spoken(tokens: Token[], index: number, language: RuleLanguage): Reading | null {
  let digits = ''
  let to = index
  let next = index
  while (next < tokens.length) {
    const group = spokenGroup(tokens, next, language)
    if (!group) break
    digits += group.digits
    to = next = group.to
    // Dictation sometimes writes them: "siete, cero, cuatro".
    if (isSign(tokens[next], ',-.') && tokens[next]!.attached) next += 1
  }
  if (to === index) return null
  const isMixed = [tokens[index - 1], tokens[next]].some((token) => token?.kind === 'number' || has(LARGE, token))
  return { found: [{ from: index, to, digits, doubtful: isMixed }], next: to }
}

function spokenGroup(tokens: Token[], index: number, language: RuleLanguage): { digits: string; to: number } | null {
  const { units, teens, tens, hundreds } = spokenWords[language]
  const wordAt = (position: number) => (tokens[position]?.kind === 'word' ? tokens[position]!.plain : '')
  const word = wordAt(index)
  const times = REPEATED.get(word)
  if (times) {
    const unit = units.get(wordAt(index + 1))
    return unit === undefined ? null : { digits: String(unit).repeat(times), to: index + 2 }
  }

  /** From 10 to 99, as in "setenta y dos" or "seventy two". */
  const belowHundred = (at: number): { value: number; to: number } | null => {
    const teen = teens.get(wordAt(at))
    if (teen !== undefined) return { value: teen, to: at + 1 }
    const ten = tens.get(wordAt(at))
    if (ten === undefined) return null
    const joined = language === 'es' ? wordAt(at + 1) === 'y' : isSign(tokens[at + 1], '-')
    const unitAt = joined ? at + 2 : at + 1
    const unit = joined || language === 'en' ? units.get(wordAt(unitAt)) : undefined
    return unit ? { value: ten + unit, to: unitAt + 1 } : { value: ten, to: at + 1 }
  }

  const unit = units.get(word)
  const hundred = hundreds.get(word) ?? (unit && wordAt(index + 1) === 'hundred' ? unit * 100 : undefined)
  if (hundred !== undefined) {
    const at = hundreds.has(word) ? index + 1 : index + 2
    const rest = belowHundred(at)
    return { digits: String(hundred + (rest?.value ?? 0)), to: rest?.to ?? at }
  }
  if (unit !== undefined) return { digits: String(unit), to: index + 1 }
  const small = belowHundred(index)
  return small && { digits: String(small.value), to: small.to }
}
