import type { Language } from './language.ts'

/**
 * `lent`: it left the house. `borrowed`: it came in. `returned`: what was lent is
 * back. `gave_back`: what was borrowed is with its owner again.
 */
export const loanEvents = ['lent', 'borrowed', 'returned', 'gave_back'] as const
export type LoanEvent = (typeof loanEvents)[number]

/** `person`: null when the words only say "him", or nobody. */
export interface LoanData {
  event: LoanEvent
  thing: string
  person: string | null
}

/** One, as a note says it. */
export interface LoanNote {
  memoryId: string
  factId: string
  authorId: string
  at: Date
  confirmed: boolean
  data: LoanData
}

export interface Alias {
  kind: 'person' | 'thing'
  alias: string
  name: string
}

export interface OpenLoan {
  direction: 'lent' | 'borrowed'
  thing: string
  person: string | null
  since: Date
  memoryId: string
  factId: string
  /** A person confirmed it, and nothing had to be guessed. */
  certain: boolean
}

/** What only a person can answer. It is asked, never chosen. */
export interface LoanQuestion {
  memoryId: string
  factId: string
  /** `person`: who is it. `loan`: which one was returned. `not_found`: nothing says that it was lent. */
  about: 'person' | 'loan' | 'not_found'
  thing: string
  person: string | null
  options: string[]
}

export const showLoan = ({ thing, person }: Pick<LoanData, 'thing' | 'person'>): string => (person ? `${thing} · ${person}` : thing)

/** "him" is who was named before, if it was not long ago. */
const RECENT = 24 * 60 * 60_000

const plain = (text: string): string =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const LEADING = /^(?:el|la|los|las|un|una|unos|unas|mi|mis|su|sus|tu|tus|nuestro|nuestra|nuestros|nuestras|the|a|an|my|our|his|her|their|your)\s+/
/** "Mi taladro" and "el taladro" are the same one. */
const thingKey = (thing: string): string => plain(thing).replace(LEADING, '')
const wordsIn = (some: string, all: string): boolean => {
  const others = new Set(all.split(' '))
  return some.split(' ').every((word) => others.has(word))
}

/**
 * What is still lent, from all that the notes say, in order. It is worked out each
 * time from the notes that the person can see, so correcting or deleting one is enough.
 * `people`: the names of the other notes, to know when a name can be of several.
 */
export function loansOf(notes: LoanNote[], people: string[], aliases: Alias[] = []): { open: OpenLoan[]; questions: LoanQuestion[] } {
  const known = new Map([...people, ...notes.flatMap(({ data }) => data.person ?? [])].map((name) => [plain(name), name]))
  const named = (kind: Alias['kind'], text: string, key: (text: string) => string) =>
    aliases.find((a) => a.kind === kind && key(a.alias) === key(text))?.name ?? text

  /** The names that it can be. One: it is clear. */
  const whoIs = (mention: string, confirmed: boolean): string[] => {
    const name = named('person', mention, plain)
    if (confirmed || name !== mention) return [name]
    const key = plain(name)
    const longer = [...known].filter(([other]) => other !== key && wordsIn(key, other)).map(([, other]) => other)
    // "Carlos Pérez" is already a full name; "Carlos" can be any of them.
    return longer.length === 0 || key.includes(' ') ? [name] : longer
  }

  let open: (OpenLoan & { key: string; who: string | null })[] = []
  const questions: LoanQuestion[] = []
  const mentioned: { authorId: string; at: Date; who: string; name: string }[] = []

  for (const { memoryId, factId, authorId, at, confirmed, data } of notes.toSorted((a, b) => a.at.getTime() - b.at.getTime() || (a.factId < b.factId ? -1 : 1))) {
    const thing = named('thing', data.thing, thingKey)
    const key = thingKey(thing)
    const ask = (about: LoanQuestion['about'], options: string[]) =>
      questions.push({ memoryId, factId, about, thing: data.thing, person: data.person, options })

    let options: string[]
    if (data.person) options = whoIs(data.person, confirmed)
    else {
      const recent = mentioned.filter((m) => m.authorId === authorId && at.getTime() - m.at.getTime() <= RECENT)
      options = [...new Map(recent.map(({ who, name }) => [who, name])).values()]
    }
    const person = options.length === 1 ? options[0]! : null
    const who = person && plain(person)
    if (person && who && data.person) mentioned.push({ authorId, at, who, name: person })

    if (data.event === 'lent' || data.event === 'borrowed') {
      const direction = data.event
      // Said twice, it is still one.
      if (open.some((loan) => loan.key === key && loan.direction === direction && loan.who === who)) continue
      open.push({ direction, thing, person: person ?? data.person, since: at, memoryId, factId, certain: confirmed && data.person !== null, key, who })
      if (!person) ask('person', options)
      continue
    }

    // Several people can be "Carlos": it is not closed until someone says who.
    if (data.person && !person) {
      ask('person', options)
      continue
    }
    const direction = data.event === 'returned' ? 'lent' : 'borrowed'
    const same = open.filter((loan) => loan.direction === direction && loan.key === key)
    const similar = same.length ? same : open.filter((loan) => loan.direction === direction && (wordsIn(key, loan.key) || wordsIn(loan.key, key)))
    // Without a name in the words, any loan of that thing can be the one.
    const matching = data.person ? similar.filter((loan) => loan.who === who) : similar
    if (matching.length === 1) open = open.filter((loan) => loan !== matching[0])
    else if (matching.length > 1) ask('loan', matching.map(showLoan))
    else if (similar.length) ask('loan', similar.map(showLoan))
    else ask('not_found', [])
  }
  // What was settled later needs no answer.
  const stillOpen = new Set(open.map(({ factId }) => factId))
  const lending = new Set(notes.filter(({ data }) => data.event === 'lent' || data.event === 'borrowed').map(({ factId }) => factId))
  return {
    open: open.map(({ key: _key, who: _who, ...loan }) => loan),
    questions: questions.filter(({ factId }) => !lending.has(factId) || stillOpen.has(factId)),
  }
}

// ---- Reading them in the words, without any AI ----

const DETERMINER = '(?:el|la|los|las|un|una|unos|unas|mi|mis|su|sus|nuestr[oa]s?|the|a|an|my|our|his|her|their|some)'
// Loose on purpose: a stricter one, with lists inside, takes forever with some long notes. Each thing is checked later.
const THINGS = `(?<things>${DETERMINER} [^.;:!?]{1,120}?)`
const A_THING = new RegExp(`^${DETERMINER}(?: [^\\s,]+){1,5}$`, 'u')
/** A simple note is short. */
const LONGEST = 240
const NAME = "\\p{Lu}[\\p{L}'’-]+(?: (?:de |del |de la )?\\p{Lu}[\\p{L}'’-]+){0,3}"
const RELATIVE =
  '(?:[Mm]i|[Mm]y) (?:mamá|papá|madre|padre|herman[oa]|hij[oa]|espos[oa]|novi[oa]|prim[oa]|tí[oa]|abuel[oa]|cuñad[oa]|suegr[oa]|sobrin[oa]|vecin[oa]|jef[ea]|amig[oa]|mom|mum|dad|mother|father|brother|sister|son|daughter|wife|husband|girlfriend|boyfriend|cousin|uncle|aunt|neighbou?r|boss|friend)'
const PERSON = `(?<person>${RELATIVE}(?: ${NAME})?|${NAME})`
const WEEKDAY = '(?:lunes|martes|miércoles|jueves|viernes|sábado|domingo)'
const WHEN =
  `(?:[Aa]yer|[Hh]oy|[Aa]noche|[Aa]nteayer|[Ee]sta (?:mañana|tarde|noche|semana)|[Ee]l ${WEEKDAY}(?: pasado)?|[Ll]a semana pasada|[Yy]esterday|[Tt]oday|[Tt]onight|[Ll]ast (?:night|week|month)|[Tt]his (?:morning|afternoon|week)|[Oo]n (?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day)`
const whole = (body: string) => new RegExp(`^(?:${WHEN},? )?${body}(?:,? ${WHEN})?[.!]*$`, 'u')

const RULES: Record<'es' | 'en', [LoanEvent, RegExp][]> = {
  es: [
    ['lent', whole(`(?:[Ll]es? )?(?:[Pp]rest[ée]|[Hh]e prestado) ${THINGS} a ${PERSON}`)],
    ['lent', whole(`[Ll]es? (?:prest[ée]|he prestado) a ${PERSON} ${THINGS}`)],
    ['lent', whole(`[Ll]es? (?:prest[ée]|he prestado) ${THINGS}`)],
    ['borrowed', whole(`${PERSON} (?:me|nos) (?:prest[óo]|ha prestado) ${THINGS}`)],
    ['borrowed', whole(`(?:[Mm]e|[Nn]os) (?:prest[óo]|ha prestado) ${PERSON} ${THINGS}`)],
    ['returned', whole(`${PERSON} (?:ya )?(?:(?:me|nos) )?(?:devolvi[óo]|ha devuelto) ${THINGS}`)],
    ['returned', whole(`(?:[Yy]a )?(?:(?:[Mm]e|[Nn]os) )?(?:[Dd]evolvi[óo]|ha devuelto) ${PERSON} ${THINGS}`)],
    ['returned', whole(`(?:[Yy]a )?(?:[Mm]e|[Nn]os) (?:devolvi[óo]|ha devuelto|devolvieron) ${THINGS}`)],
    ['gave_back', whole(`(?:[Yy]a )?(?:[Ll]es? )?(?:[Dd]evolv[íi]|he devuelto) ${THINGS} a ${PERSON}`)],
    ['gave_back', whole(`(?:[Yy]a )?[Ll]es? (?:devolv[íi]|he devuelto) a ${PERSON} ${THINGS}`)],
    ['gave_back', whole(`(?:[Yy]a )?(?:[Ll]es? )?(?:[Dd]evolv[íi]|he devuelto) ${THINGS}`)],
  ],
  en: [
    ['lent', whole(`I(?:['’]ve| have)? (?:lent|loaned) ${THINGS} to ${PERSON}`)],
    ['lent', whole(`I(?:['’]ve| have)? (?:lent|loaned) (?:him|her|them) ${THINGS}`)],
    ['lent', whole(`I(?:['’]ve| have)? (?:lent|loaned) ${PERSON} ${THINGS}`)],
    ['lent', whole(`${PERSON} (?:has )?borrowed ${THINGS}(?: from (?:me|us))?`)],
    ['borrowed', whole(`${PERSON} (?:has )?(?:lent|loaned) (?:me|us) ${THINGS}`)],
    ['borrowed', whole(`I(?:['’]ve| have)? borrowed ${THINGS} from ${PERSON}`)],
    ['returned', whole(`${PERSON} (?:has )?(?:returned|gave back|brought back|given back) ${THINGS}(?: to (?:me|us))?`)],
    ['gave_back', whole(`I(?:['’]ve| have)? (?:returned|gave back|given back) ${THINGS} to ${PERSON}`)],
    ['gave_back', whole(`I(?:['’]ve| have)? (?:returned|gave back|given back) ${THINGS}`)],
  ],
}
/** They start a sentence with a capital letter, and are nobody's name. */
const NOT_A_NAME =
  /^(?:[Éé]l|[Ee]lla|[Ee]llos|[Yy]o|[Aa]lguien|[Nn]adie|[Yy]a|[Nn]o|[Ss]i|[Cc]uando|[Tt]odavía|[Aa]ún|[Tt]ambién|[Hh]e|[Ss]he|[Tt]hey|[Ww]e|[Ii]|[Ss]omeone|[Ss]omebody|[Nn]obody|[Ww]ho|[Ww]hen|[Ii]f|[Nn]ot|[Qq]uién|[Tt]he|[Ee]l|[Ll]a|[Uu]n|[Uu]na)(?:\s|$)/u
/** The rest of a longer sentence: this is not a simple note. */
const NOT_A_THING = /(?:^|\s)(?:que|pero|porque|para|si|no|cuando|and|but|because|that|which|if|not|to|y|e|a)(?:\s|$)/u

/**
 * What a simple note says of a loan, one for each thing. Null if it is not one of
 * the usual ways of saying it, whole: it is better to miss one than to make it up.
 */
export function readLoans(text: string, language: Language | null): LoanData[] | null {
  const words = text.trim().replace(/\s+/g, ' ')
  if (words.length > LONGEST) return null
  const sets = language === 'es' || language === 'en' ? [RULES[language]] : [RULES.es, RULES.en]
  for (const [event, pattern] of sets.flat()) {
    const found = pattern.exec(words)?.groups
    if (!found) continue
    const person = found.person ?? null
    if (person && NOT_A_NAME.test(person)) continue
    const things = found.things!.split(/, and |, | y | and /)
    if (things.some((thing) => !A_THING.test(thing) || NOT_A_THING.test(thing))) continue
    return things.map((thing) => ({ event, thing, person }))
  }
  return null
}
