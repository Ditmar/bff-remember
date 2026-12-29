/** A note divided into words, numbers and signs, each one with its position in the original text. */
export interface Token {
  kind: 'word' | 'number' | 'sign' | 'line'
  /** Lowercase, with accents: "qué" isn't "que". Empty for a new line. */
  lower: string
  /** Lowercase, without accents nor the "'s" of the owner. */
  plain: string
  /** Positions of JavaScript in the note, without the "'s". */
  start: number
  end: number
  /** It ends in "'s". */
  owner: boolean
  /** The first letter is a capital one. */
  capital: boolean
  /** Every letter is a capital one: "ANA". */
  shouted: boolean
  /** It is stuck to the previous token. */
  attached: boolean
}

/** From the first token to the one before `to`. */
export interface Span {
  from: number
  to: number
}

// One way to match each character, so the time grows with the length and nothing else.
const TOKEN = /\n|[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*|\d+|\S/gu
/** With these, "'s" means "is" or "us". */
const NOT_OWNERS = new Set(['it', 'that', 'what', 'who', 'he', 'she', 'there', 'here', 'where', 'how', 'when', 'let'])
const ABBREVIATIONS = new Set([
  'dr', 'dra', 'sr', 'sra', 'srta', 'mr', 'mrs', 'ms', 'prof', 'lic', 'ing', 'arq', 'tel', 'cel', 'tfno', 'telf', 'ph',
  'av', 'avda', 'st', 'no', 'nro', 'num', 'apt', 'dpto', 'depto', 'ext', 'aprox', 'approx', 'jr', 'etc', 'vs', 'ud',
])

export function tokenize(text: string): Token[] {
  const tokens: Token[] = []
  for (const { 0: found, index } of text.matchAll(TOKEN)) {
    const lower = found.normalize('NFC').toLowerCase().replaceAll('’', "'")
    const word = /^\p{L}/u.test(found)
    const owner = word && lower.endsWith("'s") && !NOT_OWNERS.has(lower.slice(0, -2))
    const end = index + found.length - (owner ? 2 : 0)
    tokens.push({
      kind: found === '\n' ? 'line' : word ? 'word' : /^\d/.test(found) ? 'number' : 'sign',
      lower: found === '\n' ? '' : lower,
      plain: unaccented(owner ? lower.slice(0, -2) : lower).trim(),
      start: index,
      end,
      owner,
      capital: word && /^\p{Lu}/u.test(found),
      shouted: word && found.length > 1 && found === found.toUpperCase() && found !== found.toLowerCase(),
      attached: index > 0 && !/\s/.test(text[index - 1]!),
    })
  }
  return tokens
}

const unaccented = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '')

/** Sentences and lines. The sign that ends each one is part of it. */
export function sentencesOf(tokens: Token[]): Span[] {
  const sentences: Span[] = []
  let from = 0
  const close = (to: number) => {
    if (tokens.slice(from, to).some(({ kind }) => kind === 'word' || kind === 'number')) sentences.push({ from, to })
    from = to
  }
  tokens.forEach((token, index) => {
    if (token.kind === 'line') close(index + 1)
    else if (token.lower === '?' || token.lower === '!' || token.lower === '…') close(index + 1)
    else if (token.lower === '.' && endsSentence(tokens, index, from)) close(index + 1)
  })
  close(tokens.length)
  return sentences
}

function endsSentence(tokens: Token[], index: number, from: number): boolean {
  const before = tokens[index - 1]
  if (!before || tokens[index + 1]?.attached) return false
  // "Dr. Paz", "J. Paz", "1. bread"
  if (before.kind === 'word' && (ABBREVIATIONS.has(before.plain) || before.plain.length === 1)) return false
  return !(before.kind === 'number' && index - 1 === from && before.end - before.start <= 2)
}

/** Parts of a sentence, without the signs or words between them. */
export function clausesOf(tokens: Token[], sentence: Span): Span[] {
  const clauses: Span[] = []
  let from = sentence.from
  for (let index = sentence.from; index <= sentence.to; index++) {
    const token = tokens[index]
    const ends = !token || index === sentence.to || token.kind === 'line' || isSign(token, ',;:.!?…') || has(CONTRASTS, token)
    if (!ends) continue
    // The colon of 10:30 and the comma of 1,5 divide nothing.
    if (index < sentence.to && token!.attached && tokens[index + 1]?.attached && tokens[index + 1]!.kind === 'number') continue
    if (index > from) clauses.push({ from, to: index })
    from = index + 1
  }
  return clauses
}
export const CONTRASTS = new Set(['pero', 'but', 'sino', 'aunque', 'although', 'though'])

type Word = Token & { kind: 'word' }
export const isWord = (token: Token | undefined): token is Word => token?.kind === 'word'
export const isSign = (token: Token | undefined, signs: string): boolean => token?.kind === 'sign' && signs.includes(token.lower)
export const has = (words: ReadonlySet<string>, token: Token | undefined): boolean =>
  token?.kind === 'word' && words.has(token.plain)

/** The position of the first token of the span that passes, or -1. */
export function find(tokens: Token[], { from, to }: Span, test: (token: Token, index: number) => boolean): number {
  for (let index = from; index < to; index++) if (test(tokens[index]!, index)) return index
  return -1
}
export const hasAny = (token: Token | undefined, ...sets: ReadonlySet<string>[]): boolean => sets.some((words) => has(words, token))
export const some = (tokens: Token[], span: Span, words: ReadonlySet<string>): boolean =>
  find(tokens, span, (token) => has(words, token)) !== -1

/** Do these words, one after the other, start at this position? */
export const follows = (tokens: Token[], index: number, words: readonly string[]): boolean =>
  words.every((word, offset) => tokens[index + offset]?.kind === 'word' && tokens[index + offset]!.plain === word)
