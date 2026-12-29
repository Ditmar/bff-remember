import {
  AFTER_SUBJECT, BUSINESSES, CALLS, CURRENT, DETERMINERS, IN_A_PLACE, isInfinitive, KIN, looksLikePast, looksLikeService,
  NAMES_LIKE_TIMES, NOT_A_NAME, NUMBER_NOUNS, PARTICLES, PHONE_NOUNS, PLACE_KINDS, PLACES, ROLES, SAVES, TIMES_EN, TIMES_ES, TITLES,
  type RuleLanguage,
} from './lexicon.ts'
import { find, has, hasAny, isSign, isWord, type Span, type Token } from './text.ts'

export interface People {
  /** The different people whose phone it could be. */
  found: Span[]
  /** It belongs to a shop, a service, an institution or a place. */
  othersPhone: boolean
}

/** The people a sentence names, without those only used to say whose relative or office it is. */
export function findPeople(tokens: Token[], sentence: Span, number: Span, language: RuleLanguage): People {
  const reader = new Names(tokens, sentence, number, language)
  const written = reader.capitalised()
  const names = written.length ? written : reader.dictated()
  return { found: different(tokens, names), othersPhone: reader.isOfBusiness(names) || names.some((name) => reader.isPlace(name)) }
}

/** "Ana" and "Ana Paz" are the same person. The most complete name stays. Two are enough to doubt. */
function different(tokens: Token[], names: Span[]): Span[] {
  const known = names.map((name) => ({ name, words: tokens.slice(name.from, name.to).filter(isWord).map(({ plain }) => plain) }))
  const result: typeof known = []
  for (const person of known.toSorted((a, b) => b.words.length - a.words.length)) {
    if (result.some(({ words }) => person.words.every((word) => words.includes(word)))) continue
    result.push(person)
    if (result.length === 2) break
  }
  return result.map(({ name }) => name)
}

/** What says that it is the phone of the person at that place: "Ana's work number". */
const PLACES_OF_PERSON: ReadonlySet<string> = new Set(['work', 'office', 'home'])
const OPENING = '"“«\'‘('
const CLOSING = '"”»\'’)'
const MAX_WORDS = 3

class Names {
  constructor(
    private readonly tokens: Token[],
    private readonly sentence: Span,
    private readonly number: Span,
    private readonly language: RuleLanguage,
  ) {}

  private at(index: number): Token | undefined {
    const isInside = index >= this.sentence.from && index < this.sentence.to
    return isInside && !(index >= this.number.from && index < this.number.to) ? this.tokens[index] : undefined
  }

  /** Names with their capital letters, as people write or as good dictation does. */
  capitalised(): Span[] {
    const names: Span[] = []
    const { from, to } = this.sentence
    const written = this.tokens.slice(from, to).filter((token) => isWord(token) && token.plain.length > 1)
    // In "LLAMAR A ANA" capital letters say nothing.
    if (written.length > 2 && written.every(({ shouted }) => shouted)) return names
    for (let index = from; index < to; index++) {
      const name = this.capitalisedAt(index)
      if (!name) continue
      if (this.isNamedForItself(name)) names.push(name)
      index = name.to - 1
    }
    return names
  }

  private capitalisedAt(start: number): Span | null {
    let index = start
    if (has(TITLES, this.at(index))) {
      const next = isSign(this.at(index + 1), '.') ? index + 2 : index + 1
      if (this.isCapitalName(next)) index = next
    }
    if (!this.isCapitalName(index)) return null
    let to = index + 1
    while (to < this.sentence.to && !this.tokens[to - 1]!.owner) {
      const next = this.endOfNextPart(to)
      if (next === null) break
      to = next
    }
    if (index === start && this.startsPhrase(start) && to === start + 1 && !this.isSubject(start)) return null
    return { from: start, to }
  }

  private isCapitalName(index: number): boolean {
    const token = this.at(index)
    if (!isWord(token) || !token.capital) return false
    if (NAMES_LIKE_TIMES.has(token.plain)) {
      const before = this.at(index - 1)
      const isDate = has(IN_A_PLACE, before) || ['on', 'el', 'by', 'since', 'until', 'this', 'next'].includes(before?.plain ?? '')
      return token.owner || (!isDate && !['in', 'on'].includes(before?.plain ?? '') && !(this.at(index + 1)?.kind === 'number'))
    }
    // The person, not what has to be paid.
    if (token.lower === 'bill') return true
    // "Llamar", but Parker and Ferrer.
    if (this.startsPhrase(index) && this.isTask(token)) return false
    return !NOT_A_NAME.has(token.plain) && !looksLikeService(token.plain)
  }

  /** Where the name goes on: a surname, "de la Fuente", "-Paul", "J." or «Nacho». */
  private endOfNextPart(index: number): number | null {
    if (this.isCapitalName(index)) return index + 1
    const token = this.at(index)
    if (isSign(token, '-') && token!.attached && this.tokens[index + 1]?.attached && this.isCapitalName(index + 1)) return index + 2
    if (isSign(token, '.') && this.tokens[index - 1]!.plain.length === 1 && this.isCapitalName(index + 1)) return index + 2
    if (isSign(token, OPENING)) {
      const close = find(this.tokens, { from: index + 2, to: Math.min(index + 5, this.sentence.to) }, (each) => isSign(each, CLOSING))
      return close !== -1 && this.isCapitalName(index + 1) ? close + 1 : null
    }
    let next = index
    while (next - index < 3 && has(PARTICLES, this.at(next)) && this.at(next)!.plain !== 'y') next += 1
    return next > index && this.isCapitalName(next) ? next + 1 : null
  }

  /** Any word has a capital letter here. */
  private startsPhrase(index: number): boolean {
    const before = this.at(index - 1)
    return !before || (before.kind === 'sign' && !OPENING.includes(before.lower) && before.lower !== ',')
  }

  /** "Ana: 7…", "Ana's", "Ana changed…": the word that starts the phrase is who it is about. */
  private isSubject(index: number): boolean {
    const next = this.tokens[index + 1]
    if (this.tokens[index]!.owner || !next || next.kind !== 'word' || index + 1 >= this.sentence.to) return true
    return index + 1 === this.number.from || hasAny(next, AFTER_SUBJECT, PHONE_NOUNS, NUMBER_NOUNS, JOINS)
  }

  /** Not "la mamá de Ana", "Ana's boss", "en La Paz" nor "la Alcaldía". */
  private isNamedForItself({ from, to }: Span): boolean {
    let index = from - 1
    const before = this.at(index)
    // "Av. Bolívar"
    if (isSign(before, '.') && has(IN_A_PLACE, this.at(index - 1))) return false
    if (has(IN_A_PLACE, before) || has(BUSINESSES, before)) return false
    const hasTitle = has(TITLES, this.at(from))
    if (!hasTitle && has(ARTICLES, before)) return false
    while (has(ARTICLES, this.at(index)) || has(OF, this.at(index))) {
      if (has(OF, this.at(index))) {
        const owned = this.at(index - 1)
        if (hasAny(owned, KIN, ROLES, BUSINESSES) || (isWord(owned) && looksLikeService(owned.plain))) return false
      }
      index -= 1
    }
    return !this.ownsAnother(to - 1)
  }

  private ownsAnother(index: number): boolean {
    if (!this.tokens[index]!.owner) return false
    return [index + 1, index + 2].some((next) => {
      const token = this.at(next)
      return isWord(token) && !PLACES_OF_PERSON.has(token.plain) && hasAny(token, KIN, ROLES, BUSINESSES)
    })
  }

  /** Names without capital letters, only where a sentence usually has one. */
  dictated(): Span[] {
    const names: Span[] = []
    const { from, to } = this.sentence
    const add = (name: Span | null) => {
      if (!name || this.ownsAnother(name.to - 1)) return
      names.push(name)
      // "ana o luis": either of them.
      if (has(ALSO, this.at(name.to))) add(this.words(name.to + 1))
    }
    const start = find(this.tokens, this.sentence, isWord)
    let hasCall = false
    for (let index = from; index < to; index++) {
      const token = this.at(index)
      if (!isWord(token)) continue
      const { plain } = token
      if (index === start) {
        // "charly", "mi tía rosa", "the plumber charly"
        const isPhrase = hasAny(token, DETERMINERS, KIN, ROLES)
        const name = isPhrase ? this.phrase(index - 1) : this.words(index)
        if (name && this.isSubject(name.to - 1)) add(name)
      }
      if (token.owner) {
        let first = index
        while (index - first < 2 && this.isDictatedName(first - 1)) first -= 1
        if (this.isDictatedName(index)) add({ from: first, to: index + 1 })
      }
      if (NAMED.has(plain) && this.isNaming(index, start)) {
        const next = ['es', 'is'].includes(this.at(index + 1)?.plain ?? '') ? index + 2 : index + 1
        add(this.words(next))
      } else if (PHONE_NOUNS.has(plain) || NUMBER_NOUNS.has(plain)) {
        let next = index + 1
        while (has(CURRENT, this.at(next)) || has(PHONE_NOUNS, this.at(next)) || isSign(this.at(next), ':.')) next += 1
        const isOwned = has(OF, this.at(next)) || this.at(next)?.plain === 'for'
        add(isOwned ? this.phrase(next) : this.words(next))
      } else if (CALLS.has(plain) || SAVES.has(plain) || plain === 'get' || plain === 'find') {
        hasCall = true
        let next = index + 1
        while (has(AFTER_CALL, this.at(next))) next += 1
        const isPhrase = hasAny(this.at(next), DETERMINERS, KIN, ROLES)
        const name = isPhrase ? this.phrase(next - 1) : this.words(next)
        if (!['get', 'find'].includes(plain) || (name && ['at', 'on'].includes(this.tokens[name.to]?.plain ?? ''))) add(name)
      } else if ((hasCall && plain === 'a') || plain === 'con' || plain === 'with') {
        add(this.phrase(index))
      }
    }
    return names
  }

  /** "Se llama ana", "un vecino llamado luis"; not "llama a ana" nor "una llamada". */
  private isNaming(index: number, start: number): boolean {
    const { plain } = this.at(index)!
    if (plain === 'llama') return this.at(index - 1)?.plain === 'se'
    return !plain.startsWith('llamad') || (index !== start && !has(DETERMINERS, this.at(index - 1)))
  }

  /** "de renata", "de mi tía rosa", "del electricista orlando"; not "de la farmacia" nor "de la mamá de ana". */
  private phrase(index: number): Span | null {
    let hasArticle = ['del', 'al'].includes(this.at(index)?.plain ?? '')
    let next = index + 1
    if (has(DETERMINERS, this.at(next))) {
      hasArticle = true
      next += 1
    }
    const isKnown = hasAny(this.at(next), KIN, ROLES, TITLES)
    if (hasArticle && !isKnown) return null
    while (hasAny(this.at(next), KIN, ROLES) && !this.isTitle(next)) next += 1
    return this.words(next)
  }

  private isTitle(index: number): boolean {
    return has(TITLES, this.at(index)) && this.isDictatedName(isSign(this.at(index + 1), '.') ? index + 2 : index + 1)
  }

  private words(index: number): Span | null {
    let to = this.isTitle(index) ? (isSign(this.at(index + 1), '.') ? index + 2 : index + 1) : index
    const first = to
    while (to - first < MAX_WORDS && this.isDictatedName(to)) {
      to += 1
      if (this.tokens[to - 1]!.owner) break
    }
    if (to === first) return null
    let next = to
    while (next - to < 2 && has(PARTICLES, this.at(next)) && this.at(next)!.plain !== 'y' && this.at(next)!.plain !== 'al') next += 1
    if (next > to && this.isDictatedName(next)) to = next + 1
    return { from: index, to }
  }

  private isDictatedName(index: number): boolean {
    const token = this.at(index)
    if (!isWord(token) || token.plain.length < 2) return false
    if (token.plain === 'julio' || token.plain === 'abril') return this.at(index - 1)?.plain !== 'en'
    return !NOT_A_NAME.has(token.plain) && !looksLikeService(token.plain) && !looksLikePast(token) && !this.isTask(token)
  }

  private isTask({ plain }: Token): boolean {
    return this.language === 'es' && isInfinitive(plain)
  }

  /** "Buenos Aires", "San Miguel", "Edificio Alameda"; not "Ana Córdoba" nor "Ana San Martín". */
  isPlace({ from, to }: Span): boolean {
    const name = this.tokens.slice(from, to).filter(isWord)
    if (name.every((word) => has(PLACES, word))) return true
    return has(PLACE_KINDS, this.at(from - 1)) || (name.length > 1 && has(PLACE_KINDS, name[0]))
  }

  /** "Contacto de emergencia: Ana" */
  private isEmergencyContact(index: number, people: Span[]): boolean {
    if (!people.length || !this.at(index)!.plain.startsWith('emergenc')) return false
    return this.at(index - 2)?.plain === 'contacto' || this.at(index + 1)?.plain === 'contact'
  }

  /** "La farmacia 7…", "llamar al banco", "Ana's bakery"; not "Ana, la de la farmacia". */
  isOfBusiness(people: Span[]): boolean {
    const isBusiness = (index: number) => {
      const token = this.at(index)
      if (!isWord(token) || people.some(({ from, to }) => index >= from && index < to)) return false
      return has(BUSINESSES, token) || (looksLikeService(token.plain) && !has(ROLES, token))
    }
    return find(this.tokens, this.sentence, (_, index) => {
      if (!isBusiness(index) || this.isEmergencyContact(index, people)) return false
      let before = index - 1
      while (has(DESCRIBES, this.at(before)) || isSign(this.at(before), ',(')) before -= 1
      if (people.some(({ to }) => to - 1 === before) && !this.tokens[before]!.owner) return false
      if (this.tokens[before]?.owner && PLACES_OF_PERSON.has(this.tokens[index]!.plain)) return false
      const owner = this.at(before)
      if (!owner || owner.owner || hasAny(owner, PHONE_NOUNS, NUMBER_NOUNS, CALLS)) return true
      let after = index + 1
      const isLink = (token: Token) => token.kind === 'sign' || hasAny(token, BEFORE_NUMBER, PHONE_NOUNS)
      while (after < this.number.from && isLink(this.tokens[after]!)) after += 1
      return after === this.number.from
    }) !== -1
  }
}

const set = (words: string): ReadonlySet<string> => new Set(words.split(' '))
const ARTICLES = set('el la los las the al del')
const ALSO = set('y e o u and or')
const OF = set('de del of')
const JOINS = set('de del from y and o or e')
const NAMED = set('llama llamado llamada called named nombre name')
/** "Llamar mañana a…", "write down…" */
const AFTER_CALL: ReadonlySet<string> = new Set([...TIMES_ES, ...TIMES_EN, 'up', 'down', 'back', 'to', 'por', 'whatsapp'])
const DESCRIBES = set('el la los las the de del from at of a an')
const BEFORE_NUMBER = set('es is el the numero number al at on en')
