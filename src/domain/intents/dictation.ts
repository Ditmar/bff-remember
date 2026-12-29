/** Where each thing ends when nobody wrote the commas: "queso crema | pan integral | dos kilos de papa". */
import { DETERMINERS, PREPOSITIONS, QUANTITIES, UNITS, type RuleLanguage } from './lexicon.ts'
import { has, isWord, type Span, type Token } from './text.ts'
import {
  compoundAt, isDescription, isFlavourEnglish, isPlural, isPluralInSpanish, isThing, takesFlavourEnglish,
} from './things.ts'

export interface Things {
  items: Span[]
  /** False if some word could belong to one item or to the next one. */
  areClear: boolean
}

/** `inside`: the "y" that are part of a thing. */
export function thingsWithoutCommas(tokens: Token[], span: Span, language: RuleLanguage, inside: ReadonlySet<number> = new Set()): Things {
  return new Reader(tokens, span, language, inside).read()
}

class Reader {
  private areClear = true
  /** "2 kg de papa 1 kg de cebolla": if the first thing has its amount before, the others too. */
  private readonly amountsLead: boolean

  constructor(
    private readonly tokens: Token[],
    private readonly span: Span,
    private readonly language: RuleLanguage,
    private readonly inside: ReadonlySet<number>,
  ) {
    this.amountsLead = this.isAmount(span.from)
  }

  read(): Things {
    const items: Span[] = []
    for (let index = this.span.from; index < this.span.to; ) {
      const from = index
      index = Math.max(this.thing(from), from + 1)
      items.push({ from, to: index })
    }
    return { items, areClear: this.areClear }
  }

  /** The end of the thing that starts here. */
  private thing(from: number): number {
    let index = this.name(this.amount(from))
    while (index < this.span.to) {
      const token = this.tokens[index]!
      if (token.kind === 'sign' || token.attached) index += 1
      else if (this.inside.has(index)) index = this.name(this.amount(index + 1))
      // "Talla 42", "size 9"
      else if (SIZES.has(token.plain)) index += this.tokens[index + 1]?.kind === 'number' ? 2 : 1
      else if (has(PREPOSITIONS[this.language], token) && index + 1 < this.span.to) index = this.complement(index + 1)
      else if (this.isAmount(index) || has(DETERMINERS, token)) {
        if (!this.isAmountAfter(index)) return index
        index = this.amount(index)
        // "leche 2 litros huevos 12": nobody knows whose each number is.
        if (index < this.span.to) this.areClear = false
      } else if (this.continues(index)) index += 1
      else return index
    }
    return index
  }

  /** After "de", "for"…: "tornillos de 5 cm", "a cable for the lamp". */
  private complement(from: number): number {
    const index = this.amount(from)
    const last = this.tokens[index - 1]
    // "5 cm" is already the whole complement; "2 litros de" isn't.
    const isMeasure = index > from && (last?.kind === 'number' || (has(UNITS, last) && this.tokens[index - 2]?.kind === 'number'))
    return isMeasure ? index : this.name(index)
  }

  /** "dos kilos de", "1/2 kg", "a", "20 two-inch" */
  private amount(from: number): number {
    let index = from
    while (index < this.span.to) {
      const [token, before, next] = [this.tokens[index]!, this.tokens[index - 1], this.tokens[index + 1]]
      const isInside = index > from
      const isUnit = has(UNITS, token) && isInside && (before?.kind === 'number' || has(QUANTITIES, before)) && index + 1 < this.span.to
      const isOf = isInside && ['de', 'of'].includes(token.plain) && (has(UNITS, before) || has(QUANTITIES, before) || before?.kind === 'number')
      const isLinked = isInside && (token.attached || token.kind === 'sign' || (next?.attached === true && next.lower === '-'))
      if (token.kind === 'number' || isAmountWord(token) || has(DETERMINERS, token) || isUnit || isOf || isLinked) index += 1
      // "un kilo y medio de carne", "treinta y dos vasos"
      else if (isInside && ['y', 'and'].includes(token.plain) && isAmountWord(next)) index += 1
      else break
    }
    return index
  }

  /** The words that name the thing. */
  private name(from: number): number {
    return this.language === 'es' ? this.nameInSpanish(from) : this.nameInEnglish(from)
  }

  private nameInSpanish(from: number): number {
    if (!this.isBare(from)) return from
    // "nuevas pilas"
    const isBefore = isDescription(this.plain(from), 'es') && this.isBare(from + 1) && isThing(this.plain(from + 1), 'es')
    const start = isBefore ? from + 1 : from
    return start + Math.max(1, this.compound(start))
  }

  private nameInEnglish(from: number): number {
    let index = from
    // "gluten-free bread"
    while (this.isBare(index) && this.isHyphen(index + 1) && this.isBare(index + 3) && !isThing(this.plain(index + 2), 'en') && !isPlural(this.plain(index + 2))) index += 3
    while (this.isBare(index) && !this.compound(index) && isDescription(this.plain(index), 'en') && this.isBare(index + 1)) index += 1
    if (!this.isBare(index)) return index
    const compound = this.compound(index)
    if (compound) return index + compound
    const [name, next] = [this.plain(index), index + 1]
    if (!this.isBare(next) || isPlural(name)) return next
    const following = this.plain(next)
    const isNew = this.compound(next) > 0 || isDescription(following, 'en') || isThing(following, 'en') || this.tokens[next]!.shouted
    const isMadeOf = isFlavourEnglish(name) && takesFlavourEnglish(following) && !this.compound(next)
    if (isThing(name, 'en') && isNew && !isMadeOf) return next
    // "chicken bread", "kimchi rice"
    this.areClear = false
    return next + 1
  }

  /** Does this word still belong to the thing before it? */
  private continues(index: number): boolean {
    if (this.language === 'en') return false
    const plain = this.plain(index)
    // "Vitamina C"
    if (plain.length === 1) return true
    const isOf = index + 2 < this.span.to && this.tokens[index + 1]!.plain === 'de'
    if (isDescription(plain, 'es') && !(isOf && isThing(plain, 'es'))) return true
    if (isOf || isThing(plain, 'es')) return false
    // An adjective agrees with its noun: "pan galletitas" are two.
    const before = this.tokens[index - 1]
    if (isWord(before) && !isPluralInSpanish(before.plain) && isPluralInSpanish(plain)) return false
    this.areClear = false
    return true
  }

  private isHyphen(index: number): boolean {
    return index + 1 < this.span.to && this.tokens[index]!.lower === '-' && this.tokens[index]!.attached && this.tokens[index + 1]!.attached
  }
  private isBare(index: number): boolean {
    const token = this.tokens[index]
    return index < this.span.to && isWord(token) && !token.attached && !this.inside.has(index) && !has(PREPOSITIONS[this.language], token) &&
      !has(DETERMINERS, token) && !isAmountWord(token)
  }
  private plain(index: number): string {
    return this.tokens[index]!.plain
  }
  private compound(index: number): number {
    const following: string[] = []
    for (let next = index; next < Math.min(this.span.to, index + 4) && isWord(this.tokens[next]); next++) following.push(this.plain(next))
    return compoundAt(following, this.language)
  }
  private isAmount(index: number): boolean {
    const token = this.tokens[index]
    return index < this.span.to && (token?.kind === 'number' || isAmountWord(token))
  }
  /** "leche 2 litros", "huevos 12": it says how much of the thing before it. */
  private isAmountAfter(index: number): boolean {
    if (this.tokens[index]!.kind !== 'number' || this.amountsLead) return false
    let next = index + 1
    while (next < this.span.to && this.tokens[next]!.attached && this.tokens[next]!.kind !== 'word') next += 1
    if (next >= this.span.to) return true
    if (!has(UNITS, this.tokens[next])) return false
    return next + 1 >= this.span.to || !['de', 'of'].includes(this.tokens[next + 1]!.plain)
  }
}

const SIZES: ReadonlySet<string> = new Set(['talla', 'talle', 'tamano', 'numero', 'modelo', 'marca', 'size'])
/** "Extra" and "doble" describe a thing. */
const isAmountWord = (token: Token | undefined): boolean =>
  has(QUANTITIES, token) && !['extra', 'doble', 'double', 'mas', 'more'].includes(token!.plain)
