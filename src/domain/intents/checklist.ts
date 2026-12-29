import {
  ACQUIRES, ALTERNATIVES, BEFORE_OTHER_INFINITIVE, BRINGS, CONJUNCTIONS, DETERMINERS, DONE, DUTIES, EVENTS, EVERYTHING,
  EXPLANATIONS, GOES, isInfinitive, isPastInSpanish, LACKS, LINKS, LIST_NAMES,
  KIN, NEGATIONS,
  PAST_TIMES, PLANS_ES, PREFERENCES, PREPOSITIONS, PRONOUNS, QUANTITIES, REQUESTS, SHARED_BY_AND, STORES,
  TIME_UNITS, TIMES_EN, TIMES_ES, UNITS, USED_UP, VERB_PARTICLES, VERBS_EN, VERBS_WITH_THINGS,
  type RuleLanguage,
} from './lexicon.ts'
import { MAX_CHECKLIST_ITEM_LENGTH, MAX_CHECKLIST_ITEMS } from '../memory.ts'
import { denies, isQuestion } from './questions.ts'
import { CONTRASTS, find, follows, has, hasAny, isSign, isWord, some, type Span, type Token } from './text.ts'
import { thingsWithoutCommas } from './dictation.ts'
import { isDescription, isFilling, isKnownName, isMixture, isPlural, isThing, pairAround, takesFlavourEnglish } from './things.ts'

export type ChecklistReading =
  | { kind: 'checklist'; items: Span[] }
  /** It lists something, but maybe not to do it, or it isn't clear what the items are. */
  | { kind: 'doubtful' }
  | { kind: 'none'; reason: 'question' | 'negation' | 'single-item' | null }

const MIN_ITEMS = 2

/** What a part of the note says. `single`: only one thing to do. */
type Part =
  | { kind: 'list'; items: Span[] }
  | { kind: 'single'; items: Span[] }
  | { kind: 'doubtful' | 'denied' | 'question' | 'nothing' }

/** Does the note list things to do, to buy or to bring? */
export function readChecklist(tokens: Token[], sentences: Span[], language: RuleLanguage): ChecklistReading {
  const reader = new Lists(tokens, language)
  const parts = reader.lines(sentences) ?? sentences.map((sentence) => reader.sentence(sentence))
  const lists = parts.filter((part) => part.kind === 'list' || part.kind === 'single')
  const items = lists.flatMap((part) => part.items)
  if (items.length >= MIN_ITEMS) {
    const isTooLong = items.some(({ from, to }) => tokens[to - 1]!.end - tokens[from]!.start > MAX_CHECKLIST_ITEM_LENGTH)
    return items.length > MAX_CHECKLIST_ITEMS || isTooLong ? { kind: 'doubtful' } : { kind: 'checklist', items }
  }
  const is = (kind: Part['kind']) => parts.some((part) => part.kind === kind)
  if (is('doubtful')) return { kind: 'doubtful' }
  return { kind: 'none', reason: is('question') ? 'question' : is('denied') ? 'negation' : is('single') ? 'single-item' : null }
}

const NOTHING: Part = { kind: 'nothing' }
const DOUBTFUL: Part = { kind: 'doubtful' }
const BULLETS = '-*•·–—▪◦☐□'

class Lists {
  private readonly times: ReadonlySet<string>

  constructor(
    private readonly tokens: Token[],
    private readonly language: RuleLanguage,
  ) {
    this.times = language === 'es' ? TIMES_ES : TIMES_EN
  }

  /* Lists with one thing in each line. */

  /** Null if the note isn't written that way. */
  lines(sentences: Span[]): Part[] | null {
    if (!this.tokens.some(({ kind }) => kind === 'line')) return null
    const lines: Span[] = []
    let from = 0
    this.tokens.forEach(({ kind }, index) => {
      const isLast = index === this.tokens.length - 1
      if (kind !== 'line' && !isLast) return
      const to = kind === 'line' ? index : index + 1
      if (to > from) lines.push({ from, to })
      from = index + 1
    })
    const bodies = lines.map((line) => this.afterBullet(line))
    const first = bodies.findIndex(Boolean)
    const bulleted = bodies.filter((body) => body !== null)
    const [title] = lines
    if (bulleted.length >= MIN_ITEMS) {
      const intro = first > 0 ? lines[first - 1]! : null
      return this.linesUnder(intro, bulleted, true)
    }
    if (!title || lines.length <= MIN_ITEMS || bulleted.length) return null
    const isTitle = isSign(this.tokens[title.to - 1], ':') || this.isListTitle(title)
    // Whole sentences in each line are a text, not a list.
    const areShort = lines.slice(1).every((line) => this.wordsOf(line).length <= 6)
    return isTitle && areShort && sentences.length === lines.length ? this.linesUnder(title, lines.slice(1), false) : null
  }

  private linesUnder(title: Span | null, bodies: Span[], areBullets: boolean): Part[] {
    if (title) {
      if (isQuestion(this.tokens, title)) return [{ kind: 'question' }]
      if (this.isDenied(title)) return [{ kind: 'denied' }]
      if (this.isPast(title)) return [NOTHING]
    }
    const areFacts = bodies.some((body) => find(this.tokens, body, (token) => isSign(token, ':?') || has(PREFERENCES, token)) !== -1)
    const arePast = bodies.filter((body) => this.isPast(body)).length * 2 >= bodies.length
    const areTasks = bodies.every((body) => this.isVerb(body.from, body))
    if (arePast) return [NOTHING]
    const isKnown = title ? areTasks || this.isListTitle(title) || this.dutyIn(title) !== null || (areBullets && this.isForDay(title)) : areBullets
    const inTitle = title ? this.thingsOfTitle(title) : []
    if (areFacts || !isKnown || !inTitle) return [DOUBTFUL]
    const items = bodies.map((body) => this.clean(body, areTasks || this.isVerb(body.from, body))).filter((item) => item !== null)
    return [{ kind: 'list', items: [...inTitle, ...items] }]
  }

  /** "Para mañana:" */
  private isForDay(title: Span): boolean {
    return ['para', 'for'].includes(this.tokens[title.from]!.plain) && some(this.tokens, title, this.times)
  }

  /** "Para el colegio:" */
  private isForOccasion(title: Span): boolean {
    return ['para', 'for'].includes(this.tokens[title.from]!.plain) && some(this.tokens, title, OCCASIONS)
  }

  /** "Comprar leche" and the rest below: the first thing is with the verb. Null if it isn't clear. */
  private thingsOfTitle(title: Span): Span[] | null {
    if (isSign(this.tokens[title.to - 1], ':')) return []
    const cue = this.cueFrom(title.from, title)
    if (!cue || cue.denied || !has(ACQUIRES[this.language], this.tokens[cue.at])) return []
    const rest = this.withoutCircumstance({ from: this.afterVerb({ from: cue.at, to: title.to }), to: title.to }, true)
    const isWhere = (token: Token) =>
      !isWord(token) || hasAny(token, this.times, STORES, EVENTS, LIST_NAMES, DETERMINERS, PREPOSITIONS[this.language], GENERIC)
    if (this.tokens.slice(rest.from, rest.to).every(isWhere)) return []
    const isNamed = find(this.tokens, rest, (token) => isWord(token) && isThing(token.plain, this.language)) !== -1
    const items = isNamed ? this.items(rest) : DOUBTFUL
    return items.kind === 'list' ? items.items : items.kind === 'single' ? [this.clean(rest, false)!] : null
  }

  private afterBullet({ from, to }: Span): Span | null {
    const [token, next, third] = [this.tokens[from], this.tokens[from + 1], this.tokens[from + 2]]
    // "[ ] bread"
    if (isSign(token, '[') && isSign(next, ']') && from + 2 < to) return { from: from + 2, to }
    if (isSign(token, BULLETS) && from + 1 < to) return this.afterBullet({ from: from + 1, to }) ?? { from: from + 1, to }
    // "1. bread", "2) milk"
    const isNumbered = token?.kind === 'number' && isSign(next, '.)') && next!.attached && third?.attached === false
    return isNumbered && from + 2 < to ? { from: from + 2, to } : null
  }

  /* Lists inside a sentence. */

  sentence(whole: Span): Part {
    if (isQuestion(this.tokens, whole)) return { kind: 'question' }
    const sentence = this.withoutEnd(whole)
    const colon = find(this.tokens, sentence, (token, index) => isSign(token, ':') && !this.tokens[index + 1]?.attached)
    if (colon > sentence.from && colon + 1 < sentence.to) {
      return this.titled({ from: sentence.from, to: colon }, { from: colon + 1, to: sentence.to })
    }
    return this.requested(sentence) ?? this.told(sentence)
  }

  /** "Farmacia: vendas y alcohol", "Antes del viaje: cerrar el gas y regar las plantas" */
  private titled(title: Span, body: Span): Part {
    if (this.isDenied(title)) return { kind: 'denied' }
    if (this.isDone(title)) return NOTHING
    const start = this.skipLinks(body.from, body)
    if (this.isVerb(start, body) && !this.isThingLikeTask(start, body)) return this.items(body)
    const inside = this.told(body)
    if (inside.kind !== 'nothing' && inside.kind !== 'doubtful') return inside
    if (some(this.tokens, title, PAST_TIMES)) return NOTHING
    const items = this.items(body, true)
    const isKnown = this.isListTitle(title) || this.dutyIn(title) !== null
    if (isKnown) return items.kind === 'single' ? NOTHING : items
    // "For school: notebook, eraser", but not "for the exam: chapters 3 and 4".
    if (this.isForOccasion(title) && items.kind === 'list' && items.items.every((item) => this.namesThing(item))) return items
    return items.kind !== 'nothing' && this.isBareList(body) ? DOUBTFUL : NOTHING
  }

  /** "Piden copia del carnet y una foto, llevar las dos" */
  private requested(sentence: Span): Part | null {
    const request = find(this.tokens, sentence, (token) => has(REQUESTS, token))
    if (request === -1) return null
    const bring = find(this.tokens, { from: request + 1, to: sentence.to }, (token, index) =>
      has(BRINGS, token) && isSign(this.tokens[index - 1], ',;') &&
      find(this.tokens, { from: index + 1, to: Math.min(index + 4, sentence.to) }, (each) => has(EVERYTHING, each)) !== -1)
    if (bring === -1 || this.isDenied(sentence)) return null
    const start = this.tokens[request + 1]?.plain === 'for' ? request + 2 : request + 1
    return this.items({ from: start, to: bring - 1 }, true)
  }

  /** "Tengo que comprar pan y leche", "mañana llamar al banco y sacar la basura" */
  private told(sentence: Span): Part {
    let isDenied = false
    for (let from = sentence.from; from < sentence.to; ) {
      const cue = this.cueFrom(from, sentence)
      if (!cue) break
      if (!cue.denied) {
        const part = this.items({ from: cue.at, to: sentence.to }, cue.lacks)
        // "We're out of coffee and sugar", but not "of time and patience".
        const isKnown = !cue.isUsedUp || (part.kind === 'list' && part.items.every((item) => this.namesThing(item)))
        return isKnown ? part : NOTHING
      }
      isDenied = true
      // "No comprar leche, traer pan y huevos"
      const next = find(this.tokens, { from: cue.at, to: sentence.to }, (token) => isSign(token, ',;') || has(CONTRASTS, token))
      if (next === -1) break
      from = next + 1
    }
    if (isDenied) return { kind: 'denied' }
    return this.isBareList(sentence) ? DOUBTFUL : NOTHING
  }

  /** Where the things to do start, and if the note denies them. */
  private cueFrom(from: number, sentence: Span): Cue | null {
    let isDenied = false
    /** Nothing that can be the subject or the verb of the sentence so far. */
    let isOpening = true
    let isClauseOpening = true
    let hasPreference = false
    for (let index = from; index < sentence.to; index++) {
      const token = this.tokens[index]!
      if (isSign(token, ',;:') || has(CONTRASTS, token)) {
        isDenied = false
        // "Cuando llegue a casa, llamar…": what comes first only says when.
        isClauseOpening = true
        continue
      }
      if (!isWord(token)) continue
      if (denies(this.tokens, index)) {
        isDenied = true
        continue
      }
      if (has(PREFERENCES, token)) hasPreference = true

      const duty = this.dutyAt(index, sentence)
      if (duty) {
        const at = this.goal(this.skipTimes(duty.at, sentence), sentence)
        const denied = isDenied || denies(this.tokens, index - 1)
        if (at < sentence.to && (duty.takesThings || this.isAnyVerb(at, sentence))) {
          return { at, denied, lacks: duty.takesThings && !this.isVerb(at, sentence), isUsedUp: duty.isUsedUp }
        }
      }
      const isTask = this.isVerb(index, sentence) && !this.belongsToOther(index)
      const isAcquire = has(ACQUIRES[this.language], token)
      if (isTask && !hasPreference && (isOpening || (isClauseOpening && isAcquire))) {
        return { at: this.goal(index, sentence), denied: isDenied, lacks: false, isUsedUp: false }
      }
      if (this.isPlan(index, from) && index + 1 < sentence.to) return { at: index + 1, denied: isDenied, lacks: true, isUsedUp: false }
      if (!this.saysWhen(index, sentence)) isOpening = isOpening && this.isInOpeningPhrase(index, sentence)
      isClauseOpening = false
    }
    return null
  }

  /** Time words, their prepositions and what links a task to the previous one. */
  private saysWhen(index: number, sentence: Span): boolean {
    const token = this.tokens[index]!
    if (this.times.has(token.plain) || has(LINKS[this.language], token) || has(PREPOSITIONS[this.language], token)) return true
    if (has(EVENTS, token) || has(EXPLANATIONS, token) || token.plain === 'please' || token.plain === 'favor') return true
    return has(DETERMINERS, token) && index + 1 < sentence.to
  }

  /** "Antes de mudarnos…", "when I get home…", "en la tienda…": it goes on until its end. */
  private isInOpeningPhrase(index: number, sentence: Span): boolean {
    const start = find(this.tokens, sentence, isWord)
    const first = this.tokens[start]
    const isPhrase = has(EXPLANATIONS, first) || has(PREPOSITIONS[this.language], first) || (first?.plain === 'if' || first?.plain === 'si')
    return isPhrase && index - start <= 8
  }

  private belongsToOther(index: number): boolean {
    const before = this.tokens[index - 1]
    if (this.language === 'es') return isWord(before) && BEFORE_OTHER_INFINITIVE.has(before.plain) && !this.isAfterLink(index)
    return hasAny(before, NOT_BEFORE_TASK_EN, DETERMINERS)
  }
  /** "al final lavar", "por la tarde a comprar" */
  private isAfterLink(index: number): boolean {
    return this.tokens[index - 1]!.plain === 'a' && has(this.times, this.tokens[index - 2])
  }

  /** "Mañana compro pan y leche", "compraremos…", "i'll buy…" */
  private isPlan(index: number, from: number): boolean {
    if (this.language !== 'es') return false
    const token = this.tokens[index]!
    const future = /^(.+[aei]r)(?:é|emos)$/.exec(token.lower)?.[1]
    if (future && VERBS_WITH_THINGS.es.has(future)) return true
    if (!PLANS_ES.has(token.plain)) return false
    // "El domingo cocinamos" may be the last one.
    const times = token.plain.endsWith('mos') ? ONLY_FUTURE : FUTURE_TIMES
    return find(this.tokens, { from, to: index }, (each) => has(times, each)) !== -1
  }

  private dutyIn(span: Span): number | null {
    for (let index = span.from; index < span.to; index++) if (this.dutyAt(index, span)) return index
    return null
  }

  private dutyAt(index: number, sentence: Span): { at: number; takesThings: boolean; isUsedUp: boolean } | null {
    const token = this.tokens[index]!
    // "Don't forget the keys", but "I always forget the keys" and "I will never forget it".
    const isDont = (each: Token | undefined) => has(NEGATIONS, each) && !has(NEVER, each)
    if (has(FORGETS, token) && !this.tokens.slice(Math.max(0, index - 3), index).some(isDont)) return null
    const match = (phrases: readonly (readonly string[])[]) =>
      // The longest one: "olvides de" before "olvides".
      phrases.filter((phrase) => {
        const after = index + phrase.length
        // "Recordar que Ana y Luis vienen": it is a fact, not a task.
        const isFact = phrase.at(-1) !== 'que' && has(FACTS, this.tokens[after])
        return follows(this.tokens, index, phrase) && after <= sentence.to && !isFact
      }).toSorted((a, b) => b.length - a.length)[0]
    const duty = match(DUTIES[this.language])
    // "Tengo que mañana comprar": the verb may come later.
    const isFollowed = duty && this.isAnyVerb(this.skipTimes(index + duty.length, sentence), sentence)
    const lack = isFollowed ? undefined : match(LACKS[this.language])
    const usedUp = isFollowed || lack ? undefined : match(USED_UP[this.language])
    const found = lack ?? usedUp ?? duty
    return found ? { at: index + found.length, takesThings: !!(lack ?? usedUp), isUsedUp: usedUp !== undefined } : null
  }

  private skipTimes(index: number, sentence: Span): number {
    let next = index
    while (next < sentence.to && (has(this.times, this.tokens[next]) || this.tokens[next]!.plain === 'to')) next += 1
    return next
  }
  private skipLinks(index: number, span: Span): number {
    let next = follows(this.tokens, index, ['al', 'final']) ? index + 1 : index
    while (next < span.to && has(LINKS[this.language], this.tokens[next])) next += 1
    return next
  }

  /** "Pasar por la farmacia a comprar…", "stop by the store for…": the list is what one goes for. */
  private goal(index: number, sentence: Span): number {
    if (!has(GOES[this.language], this.tokens[index])) return index
    const comma = find(this.tokens, { from: index, to: sentence.to }, (token) => isSign(token, ',;'))
    const reach = { from: index + 1, to: comma === -1 ? sentence.to : comma }
    const verb = find(this.tokens, { from: index + 2, to: reach.to }, (token, at) =>
      has(ACQUIRES[this.language], token) && !has(CONJUNCTIONS[this.language], this.tokens[at - 1]))
    if (verb !== -1) return verb
    // "Pasar por la farmacia por vendas": the second one is the reason.
    const isReason = ({ plain }: Token) => plain === 'for' || plain === 'por'
    const start = this.tokens[index]!.plain === 'pasar' ? find(this.tokens, reach, isReason) : index
    const reason = start === -1 ? -1 : find(this.tokens, { from: start + 1, to: reach.to }, isReason)
    return reason !== -1 && reason + 1 < sentence.to ? reason + 1 : index
  }

  private isVerb(index: number, span: Span): boolean {
    const token = this.tokens[index]
    if (!isWord(token) || index >= span.to) return false
    const next = index + 1 < span.to ? this.tokens[index + 1] : undefined
    if (this.language === 'es') return isInfinitive(token.plain) || (ACQUIRES.es.has(token.plain) && !isSign(next, ','))
    if (!VERBS_EN.has(token.plain) || token.owner || next?.plain === 'sure') return false
    // "Water, gas and rent" are things; "water the plants" is something to do.
    // "Wash and fold the laundry"
    if (has(CONJUNCTIONS.en, next)) return index + 3 < span.to && has(VERBS_EN, this.tokens[index + 2]) && has(DETERMINERS, this.tokens[index + 3])
    return isWord(next) ? !BE_EN.has(next.plain) : next?.kind === 'number'
  }

  /** After "have to" or "must", almost any word is a verb. */
  private isAnyVerb(index: number, span: Span): boolean {
    if (this.isVerb(index, span)) return true
    const token = this.tokens[index]
    if (this.language === 'es' || index >= span.to || !isWord(token)) return false
    return has(BEFORE_VERB_EN, this.tokens[index - 1]) && !hasAny(token, DETERMINERS, QUANTITIES, BE_EN)
  }

  /** The start of another task. In English, "marinate the beef" too. */
  private startsTask(index: number, span: Span): boolean {
    if (this.isVerb(index, span)) return true
    const [token, next] = [this.tokens[index], this.tokens[index + 1]]
    return this.language === 'en' && isWord(token) && index + 1 < span.to && has(DETERMINERS, next) && !token.owner &&
      !has(DETERMINERS, token) && !has(PREPOSITIONS.en, token) && !QUANTITIES.has(token.plain) && !UNITS.has(token.plain) &&
      !isPlural(token.plain) && !isThing(token.plain, 'en')
  }

  /** "Hand soap", "paint brushes", "copy paper": among things, these are verbs only before "the", "my", a name… */
  private isThingLikeTask(index: number, span: Span): boolean {
    const next = index + 1 < span.to ? this.tokens[index + 1] : undefined
    return this.language === 'en' && has(VERBS_LIKE_THINGS_EN, this.tokens[index]) &&
      !hasAny(next, DETERMINERS, PRONOUNS, KIN, VERB_PARTICLES) && !(isWord(next) && next.capital)
  }

  /* The items. */

  /** `inThings`: what comes before announces things, not tasks: "we need", "groceries:". */
  private items(whole: Span, inThings = false): Part {
    const region = this.withoutExplanation(this.withoutEnd(whole))
    const divided = this.divide(region)
    if (!divided) return DOUBTFUL
    const { pieces } = divided
    // "Faltan dos semanas y tres días"
    if (pieces.some(({ from }) => !isInfinitive(this.tokens[from]!.plain) && has(TIME_UNITS, this.tokens[from + 1]))) return NOTHING

    if (this.sharesNextWord(pieces)) return DOUBTFUL

    /** Each task with the things that share its verb. */
    const groups: Span[][] = []
    for (const piece of pieces) {
      const from = this.skipLinks(piece.from, piece)
      if (from >= piece.to) continue
      const part = { from, to: piece.to }
      const areThings = groups.length ? inThings || has(ACQUIRES[this.language], this.tokens[groups.at(-1)![0]!.from]) : inThings
      const isTask = this.startsTask(from, part) && !(areThings && this.isThingLikeTask(from, part))
      if (isTask || !groups.length) groups.push([part])
      else groups.at(-1)!.push(part)
    }
    const first = groups[0]?.[0]
    if (!first) return NOTHING

    const items: Span[] = []
    let hasThings = false
    for (const group of groups) {
      const [head] = group
      const isNamedThing = inThings && head === first && this.isThingLikeTask(head!.from, head!)
      const isTask = !isNamedThing && (this.startsTask(head!.from, head!) || (head === first && this.isAnyVerb(head!.from, head!)))
      const isLast = group === groups.at(-1)
      if (!isTask) {
        // Only names of people: "faltan Ana, Luis y Marta".
        if (group.length >= MIN_ITEMS && group.every(({ from, to }) => this.areNames({ from, to }))) return DOUBTFUL
        if (group.some(({ from }) => has(PREPOSITIONS[this.language], this.tokens[from]))) return DOUBTFUL
        const things = this.things(group, isLast, divided)
        if (!things) return DOUBTFUL
        items.push(...things)
        hasThings = true
      } else if (group.length === 1) {
        const things = divided.hasCommas ? null : this.dictatedThings(head!, divided.inside)
        const item = this.clean(head!, true)
        if (things) items.push(...things)
        else if (item) items.push(item)
        if (things) hasThings = true
      } else if (has(VERBS_WITH_THINGS[this.language], this.tokens[head!.from]) || this.isEnclitic(head!.from)) {
        const spans = [{ from: this.afterVerb(head!), to: head!.to }, ...group.slice(1)]
        // "Llevar a los chicos al parque y al cine"
        if (spans.some(({ from }) => has(PREPOSITIONS[this.language], this.tokens[from]))) return DOUBTFUL
        // "Take Tom and Anna to school"
        const isPerson = ({ from }: Span) => isWord(this.tokens[from]) && this.tokens[from]!.capital && !this.namesThing({ from, to: from + 1 })
        if (has(CARRIES, this.tokens[head!.from]) && spans.every(isPerson)) return DOUBTFUL
        const things = this.things(spans, isLast, divided)
        if (!things) return DOUBTFUL
        items.push(...things)
        hasThings = true
      } else if (group.length > 2) {
        // "Llamar a Ana, Luis y Marta": who knows if it is one thing or three.
        return DOUBTFUL
      } else {
        const item = this.clean({ from: head!.from, to: group.at(-1)!.to }, true)
        if (item) items.push(item)
      }
    }
    if (items.length >= MIN_ITEMS) return { kind: 'list', items }
    if (!items.length) return NOTHING
    // "Llamar al banco" can be part of a list that goes on in the next sentence; "necesito ayuda" can't.
    return { kind: 'single', items: !hasThings && this.isVerb(first.from, first) ? items : [] }
  }

  /** "Imprimir, firmar y enviar el contrato", "red, green and yellow peppers", "vino tinto y blanco": a part is said only once. */
  private sharesNextWord(pieces: Span[]): boolean {
    return pieces.some((piece, position) => {
      const [word, second] = this.wordsOf(piece)
      if (!word || second) return false
      const next = pieces[position + 1]
      if (this.language === 'es') {
        if (isInfinitive(word.plain)) return !!next && isInfinitive(this.tokens[next.from]!.plain) && this.wordsOf(next).length > 1
        return position > 0 && isDescription(word.plain, 'es') && !isThing(word.plain, 'es')
      }
      if (VERBS_EN.has(word.plain) && !isThing(word.plain, 'en')) return !!next && this.isVerb(next.from, next)
      return !!next && isDescription(word.plain, 'en') && !isThing(word.plain, 'en')
    })
  }

  /** "Comprar leche huevos pan": without commas nor "y", only if there is no doubt. */
  private dictatedThings(task: Span, inside: ReadonlySet<number>): Span[] | null {
    if (!has(VERBS_WITH_THINGS[this.language], this.tokens[task.from])) return null
    const rest = this.withoutCircumstance({ from: this.afterVerb(task), to: task.to }, true)
    if (has(PREPOSITIONS[this.language], this.tokens[rest.from])) return null
    const { items, areClear } = thingsWithoutCommas(this.tokens, rest, this.language, inside)
    if (!areClear || items.length < 3 || !items.every((item) => this.namesThing(item))) return null
    return items.map((item) => this.clean(item, false)).filter((item) => item !== null)
  }

  private namesThing(span: Span): boolean {
    return find(this.tokens, span, (token) => isWord(token) && isThing(token.plain, this.language)) !== -1
  }

  private areNames(span: Span): boolean {
    const words = this.wordsOf(span)
    return words.length > 0 && words.every(({ capital }) => capital)
  }

  /** "Comprarle a Ana…" */
  private isEnclitic(index: number): boolean {
    const verb = /^(.+[aei]r)(?:me|se|le|les|lo|la|los|las|nos)$/.exec(this.tokens[index]!.plain)?.[1]
    return this.language === 'es' && verb !== undefined && VERBS_WITH_THINGS.es.has(verb)
  }

  /** Null if it isn't clear where each one ends. */
  private things(group: Span[], isLast: boolean, { hasCommas, inside }: Division): Span[] | null {
    if (this.areIngredients(group, inside)) return null
    const items: Span[] = []
    for (const [index, thing] of group.entries()) {
      if (index && this.sharesComplement(group, index)) return null
      const endsList = isLast && index === group.length - 1
      const whole = endsList ? this.withoutCircumstance(thing, true) : thing
      const { items: things, areClear } = hasCommas ? { items: [whole], areClear: true } : thingsWithoutCommas(this.tokens, whole, this.language, inside)
      // The "y" comes before the last one: "… and cough drops" is only one, unless another amount follows.
      const isFinal = endsList && has(CONJUNCTIONS[this.language], this.tokens[thing.from - 1])
      const isAmount = ({ from }: Span) => this.tokens[from]!.kind === 'number' || has(QUANTITIES, this.tokens[from])
      const isOne = isFinal && !(areClear && things.slice(1).every(isAmount))
      if (!areClear && !isOne) return null
      for (const each of isOne ? [whole] : things) {
        const item = this.clean(each, false)
        if (item) items.push(item)
      }
    }
    return items
  }

  /** "Una torta de chocolate, crema y frutillas", "a pizza with cheese, ham and mushrooms": one dish or three things. */
  private areIngredients([first, ...others]: Span[], inside: ReadonlySet<number>): boolean {
    if (!first || others.length < 2) return false
    const isLoose = (span: Span) => span.to - span.from === 1 && this.wordsOf(span).some(({ plain }) => isFilling(plain))
    const at = find(this.tokens, { from: first.from + 1, to: first.to - 1 }, (token) => ['de', 'of', 'con', 'with'].includes(token.plain))
    if (at === -1 || !isLoose({ from: first.to - 1, to: first.to }) || !others.every(isLoose)) return false
    if (find(this.tokens, first, (_, index) => inside.has(index)) !== -1) return false
    return ['con', 'with'].includes(this.tokens[at]!.plain) || isMixture(this.tokens[at - 1]!.plain)
  }

  /** "Flores y un regalo para Ana y Luis", "pan, comida para el perro y el gato": who knows if the last one is another thing. */
  private sharesComplement(group: Span[], index: number): boolean {
    const [before, after] = [group[index - 1]!, group[index]!]
    // "Regalos para Ana, Luis y Marta"
    const isPerson = (span: Span) => this.areNames(span) && !this.namesThing(span)
    if (group.slice(index).every(isPerson) && has(SHARED_BY_AND, this.tokens[before.to - 2]) && isPerson({ from: before.to - 1, to: before.to })) return true
    if (!has(CONJUNCTIONS[this.language], this.tokens[after.from - 1])) return false
    let last = before.to - 1
    while (last > before.from && !has(PREPOSITIONS[this.language], this.tokens[last])) last -= 1
    if (!has(SHARED_BY_AND, this.tokens[last]) || before.to - last > 4) return false
    if (this.areNames(after) || has(KIN, this.tokens[after.from])) return true
    const isDefinite = (at: number) => has(DEFINITE, this.tokens[at])
    return isDefinite(last + 1) && isDefinite(after.from) && !group.slice(0, index).some(({ from }) => isDefinite(from))
  }

  /** The first thing after "pick up", "bring to school", "llevar al campamento", "comprarle a Ana". */
  private afterVerb({ from, to }: Span): number {
    let index = from + 1
    const isPart = (token: Token | undefined) =>
      this.language === 'en' ? hasAny(token, VERB_PARTICLES, PRONOUNS) : has(PRONOUNS, token) && !has(DETERMINERS, token)
    while (index < to && isPart(this.tokens[index])) index += 1
    // "Lavar y planchar la ropa"
    if (has(CONJUNCTIONS[this.language], this.tokens[index]) && index + 2 < to) index += 2
    // "Comprar mañana pan"
    while (index + 1 < to && has(this.times, this.tokens[index])) index += 1
    const isPlace = has(PREPOSITIONS[this.language], this.tokens[index])
    if (!isPlace) return index
    let after = index + 1
    while (after < to && has(DETERMINERS, this.tokens[after])) after += 1
    after += 1
    const isThing = isWord(this.tokens[after]) || this.tokens[after]?.kind === 'number'
    return after < to && isThing ? after : index
  }

  /** The parts between commas and "y". Null if there are alternatives, "pan o tortillas", or if it isn't clear. */
  private divide(region: Span): Division | null {
    // Not the one of "1,5 kg".
    const isDecimal = (index: number) => this.tokens[index + 1]?.kind === 'number' && this.tokens[index + 1]!.attached
    const isComma = (index: number) => isSign(this.tokens[index], ',;') && !isDecimal(index)
    const isConjunction = (index: number) => has(CONJUNCTIONS[this.language], this.tokens[index]) || isSign(this.tokens[index], '&+')
    const pieces = this.split(region, isComma)
    const isLonger = pieces.length > 1 || this.split(region, isConjunction).length > 1
    if (isLonger && some(this.tokens, region, ALTERNATIVES)) return null
    const inside = this.joinsInside(pieces, isConjunction)
    if (!inside) return null
    const isJoin = (index: number) => isConjunction(index) && !inside.has(index)

    if (pieces.length === 1) {
      const parts = this.unpunctuated(region, isJoin)
      return parts && { pieces: parts, hasCommas: false, inside }
    }
    const result: Span[] = []
    for (const [position, piece] of pieces.entries()) {
      const joined = this.split(piece, isJoin)
      const startsJoined = isJoin(piece.from)
      if (this.isOnlyTime(piece)) continue
      const isTask = (part: Span) => this.startsTask(this.skipLinks(part.from, part), part)
      const isClear = position === 0 || joined.length <= 2 || joined.slice(1).every(isTask) || joined.every((part) => this.namesThing(part))
      if (!isClear) return null
      result.push(...joined)
      // "…, leche y huevos, que vienen visitas": the list was already closed.
      const isClosed = joined.length > 1 || startsJoined
      const next = pieces[position + 1]
      if (!isClosed || !next || isTask(next) || isJoin(next.from) || this.isOneThing(next, isJoin)) continue
      const said = this.wordsOf(next).filter((token) => !has(DETERMINERS, token))
      // "…, leche y huevos, kimchi": it may be one more, and it can't be lost without saying it.
      if (said.length <= 2 && !said.some((token) => has(COURTESIES, token))) return null
      break
    }
    return { pieces: result, hasCommas: true, inside }
  }

  /** "…, arroz y fideos" after a list that seemed closed. */
  private isOneThing(piece: Span, isJoin: (index: number) => boolean): boolean {
    return this.split(piece, isJoin).every((part) => {
      const { items, areClear } = thingsWithoutCommas(this.tokens, part, this.language)
      return areClear && items.length === 1 && this.namesThing(part)
    })
  }

  /**
   * The "y" that are part of an item: "sal y pimienta", "un kilo y medio", "sándwiches
   * de jamón y queso". Null if one could also be the end of the list.
   */
  private joinsInside(pieces: Span[], isConjunction: (index: number) => boolean): Set<number> | null {
    const inside = new Set<number>()
    const maybe: { index: number; piece: Span; isMixture: boolean; isWhole: boolean }[] = []
    let ends = 0
    for (const piece of pieces) {
      for (let index = piece.from + 1; index + 1 < piece.to; index++) {
        if (!isConjunction(index)) continue
        const pair = pairAround(this.plainWords(piece.from, index, -3), this.plainWords(index + 1, piece.to, 3))
        const isMixed = this.isMixtureAt(index, piece)
        const isBeforeName = pair !== null && index + pair.right + 1 < piece.to && this.isDescribedByPair(index + pair.right + 1)
        if (pair?.kind === 'fixed' || isBeforeName || (pair && isMixed) || this.isAmountAt(index) || this.isVerbPairAt(index, piece)) inside.add(index)
        else if (pair || isMixed) {
          const start = this.startsTask(piece.from, piece) ? this.afterVerb(piece) : piece.from
          const isWhole = pair !== null && pieces.length === 1 && index - pair.left === start && index + pair.right + 1 === piece.to
          maybe.push({ index, piece, isMixture: isMixed, isWhole })
        } else ends += 1
      }
    }
    for (const { index, piece, isMixture, isWhole } of maybe) {
      // Another "y" closes the list, or it comes later.
      if (ends || piece !== pieces.at(-1) || isWhole) inside.add(index)
      else if (isMixture) return null
    }
    return inside
  }

  private plainWords(from: number, to: number, count: number): string[] {
    const span = count < 0 ? { from: Math.max(from, to + count), to } : { from, to: Math.min(to, from + count) }
    return this.wordsOf(span).map(({ plain }) => plain)
  }

  /** "Peanut butter and jelly sandwiches" */
  private isDescribedByPair(index: number): boolean {
    const token = this.tokens[index]
    return this.language === 'en' && isWord(token) && takesFlavourEnglish(token.plain)
  }

  /** "Ensalada de tomate y cebolla", "burgers with lettuce and tomato" */
  private isMixtureAt(index: number, piece: Span): boolean {
    const isFillingAt = (at: number) => at < piece.to && isWord(this.tokens[at]) && isFilling(this.tokens[at]!.plain)
    if (!isFillingAt(index - 1) || !isFillingAt(index + 1) || ['de', 'of'].includes(this.tokens[index + 2]?.plain ?? '')) return false
    let at = index - 2
    while (at > piece.from && isWord(this.tokens[at]) && isDescription(this.tokens[at]!.plain, this.language)) at -= 1
    const preposition = this.tokens[at]
    if (at <= piece.from || !isWord(preposition)) return false
    if (['con', 'with'].includes(preposition.plain)) return true
    let head = at - 1
    while (head > piece.from && isWord(this.tokens[head]) && isDescription(this.tokens[head]!.plain, this.language)) head -= 1
    return ['de', 'of'].includes(preposition.plain) && isWord(this.tokens[head]) && isMixture(this.tokens[head]!.plain)
  }

  /** "Un kilo y medio de carne", "a pound and a half", "treinta y dos vasos" */
  private isAmountAt(index: number): boolean {
    const [before, next, after] = [this.tokens[index - 1], this.tokens[index + 1], this.tokens[index + 2]]
    const isHalf = has(HALVES, next) || (next?.plain === 'a' && has(HALVES, after))
    const end = this.tokens[index + (next?.plain === 'a' ? 3 : 2)]
    const isAfterAmount = before?.kind === 'number' || hasAny(before, UNITS, QUANTITIES)
    // "Un kilo y media docena de huevos" are two.
    if (isHalf && isAfterAmount && !has(UNITS, end)) return true
    return has(TENS, before) && hasAny(next, QUANTITIES)
  }

  /** "Lavar y planchar la ropa": two verbs for the same thing. */
  private isVerbPairAt(index: number, piece: Span): boolean {
    const [first, second] = [this.tokens[index - 1], this.tokens[index + 1]]
    const isAlone = index - 1 === piece.from || has(CONJUNCTIONS[this.language], this.tokens[index - 2])
    if (!isAlone || !isWord(first) || !isWord(second) || index + 2 >= piece.to) return false
    if (this.language === 'es') return isInfinitive(first.plain) && isInfinitive(second.plain) && has(DETERMINERS, this.tokens[index + 2])
    return VERBS_EN.has(first.plain) && VERBS_EN.has(second.plain) && has(DETERMINERS, this.tokens[index + 2])
  }

  /** Dictation has no commas: "regar las plantas darle de comer al gato y cerrar el gas". */
  private unpunctuated(region: Span, isJoin: (index: number) => boolean): Span[] | null {
    const joined = this.split(region, isJoin)
    const tasks = joined.flatMap((part) => this.tasksIn(part))
    // Two tasks without anything between them may be one with a surname: "llamar a Pedro Ferrer".
    if (joined.length < 2) return tasks.length > 2 ? tasks : joined
    if (tasks.length > joined.length || joined.length !== 2) return tasks
    const [head, last] = joined as [Span, Span]
    if (this.startsTask(this.skipLinks(last.from, last), last)) return joined
    const start = this.startsTask(head.from, head) ? this.afterVerb(head) : head.from
    const { items } = thingsWithoutCommas(this.tokens, { from: start, to: head.to }, this.language)
    // "un regalo para Ana y Luis", "comida para el perro y el gato"
    const isShared = find(this.tokens, { from: start + 1, to: head.to }, (token) => has(SHARED_BY_AND, token)) !== -1 && !this.isWholeName(head, last)
    return items.length === 1 && isShared ? null : joined
  }

  /** "Arroz con leche y galletas": the first thing has a known name that is over, and the second one can't be part of it. */
  private isWholeName(head: Span, last: Span): boolean {
    const words = this.plainWords(last.from, last.to, 4)
    return isKnownName(this.plainWords(head.from, head.to, -3), this.language) && this.namesThing(last) && !words.some(isFilling)
  }

  /** The tasks of a text without commas. */
  private tasksIn(part: Span): Span[] {
    const starts = [part.from]
    for (let index = part.from + 1; index < part.to; index++) {
      const [token, before, next] = [this.tokens[index], this.tokens[index - 1], this.tokens[index + 1]]
      if (!isWord(token) || !isWord(before) || index + 1 >= part.to) continue
      const isTask =
        this.language === 'es'
          ? isInfinitive(token.plain) && !token.capital && !isInfinitive(before.plain) && !hasAny(before, BEFORE_OTHER_INFINITIVE, DETERMINERS) &&
            !this.isConjunctionInside(index)
          : this.isVerb(index, part) && !hasAny(before, DETERMINERS, PREPOSITIONS.en, NOT_BEFORE_TASK_EN, VERBS_EN) &&
            (hasAny(next, DETERMINERS, VERB_PARTICLES) || (ONLY_VERBS_EN.has(token.plain) && !this.isConjunctionInside(index)))
      const isStart = this.isVerb(starts.at(-1)!, part) ? index - starts.at(-1)! >= 2 : true
      if (isTask && isStart) starts.push(index)
    }
    return starts.map((from, position) => ({ from, to: starts[position + 1] ?? part.to }))
  }
  private isConjunctionInside(index: number): boolean {
    return has(CONJUNCTIONS[this.language], this.tokens[index - 1])
  }

  private split(span: Span, isSeparator: (index: number) => boolean): Span[] {
    const parts: Span[] = []
    let from = span.from
    for (let index = span.from; index <= span.to; index++) {
      if (index < span.to && !isSeparator(index)) continue
      if (index > from) parts.push({ from, to: index })
      from = index + 1
    }
    return parts
  }

  /** The item without what isn't part of it: signs, "the", "my". Null if nothing is left. */
  private clean(span: Span, isTask: boolean): Span | null {
    let { from, to } = isTask ? this.withoutCircumstance(span, false) : span
    while (from < to && !isWord(this.tokens[from]) && this.tokens[from]!.kind !== 'number') from += 1
    while (from < to && this.tokens[to - 1]!.kind === 'sign' && !isSign(this.tokens[to - 1], ')"”»%')) to -= 1
    if (!isTask) while (to - from > 1 && has(NOT_IN_ITEM, this.tokens[from])) from += 1
    if (from >= to) return null
    const words = this.wordsOf({ from, to })
    if (words.length === 1 && [PRONOUNS, DETERMINERS, ETCETERA].some((set) => has(set, words[0]))) return null
    return { from, to }
  }

  /** "Tomorrow", "for the party", "antes del viaje": when or what for, at the end. */
  private withoutCircumstance(span: Span, areThings: boolean): Span {
    const { from } = span
    let { to } = span
    for (let index = from + 1; index < to; index++) {
      const token = this.tokens[index]!
      if (!isWord(token) || has(DETERMINERS, this.tokens[index - 1])) continue
      const { plain } = token
      const isPreposition = has(PREPOSITIONS[this.language], token) && plain !== 'de' && plain !== 'of'
      let next = index + 1
      while (next < to && (has(DETERMINERS, this.tokens[next]) || has(NEXT, this.tokens[next]))) next += 1
      const object = next < to ? this.tokens[next] : undefined
      const isTime = (each: Token | undefined) => has(this.times, each)
      // "Hornear 40 minutos" says how long, not when.
      const isDuration = has(TIME_UNITS, token) && (this.tokens[index - 1]!.kind === 'number' || has(QUANTITIES, this.tokens[index - 1]))
      const isBeforeTime = (hasAny(token, TIME_STARTS) || isPreposition) && isTime(object)
      const startsTime = (isTime(token) && !isDuration) || isBeforeTime || (isPreposition && this.isClock(next, to))
      const startsReason = has(EXPLANATIONS, token) || AT_THE_END.some((phrase) => follows(this.tokens, index, phrase))
      const isFor = isPreposition && plain !== 'with' && plain !== 'con' && this.isPurpose(index, next, to)
      const startsPurpose = areThings && (isFor || (plain === 'camping' && index === to - 1))
      if (startsTime || startsReason || startsPurpose) {
        to = index
        break
      }
    }
    return { from, to }
  }

  private isPurpose(index: number, next: number, to: number): boolean {
    const object = next < to ? this.tokens[next] : undefined
    // "Pollo al horno"
    if (has(COOKED, object)) return false
    // "For Lucy's party"
    if (object?.owner && has(EVENTS, this.tokens[next + 1]) && next + 1 < to) return true
    if (has(OCCASIONS, object)) return true
    // "Ajo para la salsa" is garlic; "fideos para sopa" are a kind of noodles.
    if (['para', 'for'].includes(this.tokens[index]!.plain) && has(THE, this.tokens[next - 1]) && next === to - 1 && has(DISHES, object)) return true
    return ['to', 'a', 'al'].includes(this.tokens[index]!.plain) || has(EVENTS, object) || has(STORES, object)
  }

  /** "at 5", "a las 5" */
  private isClock(index: number, to: number): boolean {
    return this.tokens[index]?.kind === 'number' && index < to && /^\d{1,2}$/.test(this.tokens[index]!.lower) &&
      ['at', 'las', 'la'].includes(this.tokens[index - 1]?.plain ?? '')
  }

  /** The end of the sentence and its signs. */
  private withoutEnd({ from, to }: Span): Span {
    let end = to
    while (end > from && (this.tokens[end - 1]!.kind === 'line' || isSign(this.tokens[end - 1], '.!…'))) end -= 1
    return { from, to: end }
  }

  /** "…y pan porque vienen visitas", "…, que se acabaron" */
  private withoutExplanation({ from, to }: Span): Span {
    const start = find(this.tokens, { from: from + 1, to }, (token, index) =>
      ['porque', 'because', 'pues', 'since'].includes(token.plain) || (token.lower === 'que' && isSign(this.tokens[index - 1], ',')))
    if (start === -1) return { from, to }
    return { from, to: isSign(this.tokens[start - 1], ',') ? start - 1 : start }
  }

  private isOnlyTime(piece: Span): boolean {
    return this.wordsOf(piece).every((token) => hasAny(token, this.times, DETERMINERS, PREPOSITIONS[this.language]))
  }

  private isListTitle(title: Span): boolean {
    const isKnown = find(this.tokens, title, (token) => hasAny(token, STORES, LIST_NAMES, ACQUIRES[this.language])) !== -1
    if (isKnown && this.wordsOf(title).length <= 8) return true
    if (TITLES.some((phrase) => follows(this.tokens, title.from, phrase.split(' ')))) return true
    // "Para el viaje:", "for the party:"
    return ['para', 'for'].includes(this.tokens[title.from]!.plain) && find(this.tokens, title, (token) => has(EVENTS, token)) !== -1
  }

  /** "Leche, huevos, pan": nothing says what for. */
  private isBareList(sentence: Span): boolean {
    const pieces = this.split(sentence, (index) => isSign(this.tokens[index], ',;') || has(CONJUNCTIONS[this.language], this.tokens[index]))
    return pieces.length >= 3 && pieces.every((piece) => this.wordsOf(piece).filter((token) => !has(DETERMINERS, token)).length <= 2)
  }

  private isDenied(span: Span): boolean {
    return find(this.tokens, span, (_, index) => denies(this.tokens, index)) !== -1
  }
  private isDone(span: Span): boolean {
    return find(this.tokens, span, (token) => has(DONE, token) || (this.language === 'es' && isPastInSpanish(token))) !== -1
  }
  private isPast(span: Span): boolean {
    return some(this.tokens, span, PAST_TIMES) || this.isDone(span)
  }
  private wordsOf({ from, to }: Span): Token[] {
    return this.tokens.slice(from, to).filter(isWord)
  }
}

interface Division {
  pieces: Span[]
  hasCommas: boolean
  /** The "y" that are part of an item. */
  inside: ReadonlySet<number>
}

/** Where the things to do start. `lacks`: only things are named, without a verb. */
interface Cue {
  at: number
  denied: boolean
  lacks: boolean
  isUsedUp: boolean
}

const set = (words: string): ReadonlySet<string> => new Set(words.split(' '))
const DEFINITE = set('el la los las al the my mi mis')
const GENERIC = set('cosas esto lo siguiente things stuff this these following')
const COOKED = set('horno parrilla vapor plancha ajillo carbon brasa grill')
/** What a list can be for, at its end. */
const OCCASIONS = set('colegio cole escuela universidad uni clase clases oficina examen reunion school college university class office exam meeting')
/** What the last things of a list are cooked for. */
const DISHES = set('salsa ensalada sopa guiso pizza torta tarta pastel receta sauce salad soup stew cake pie recipe')
const THE = set('el la los las the')
const COURTESIES = set('gracias porfa porfavor urgente thanks please urgent')
/** They also take people. */
const CARRIES = set('llevar traer recoger buscar take pick bring drop get')
const HALVES = set('medio media cuarto half quarter')
const TENS = set('treinta cuarenta cincuenta sesenta setenta ochenta noventa')
/** Verbs that are never the name of a thing. */
const ONLY_VERBS_EN = set('buy get pay call bring send cook bake prepare renew fix schedule cancel confirm submit return take make finish')
const VERBS_LIKE_THINGS_EN = set(
  'paint water mail plant iron tape file light text drink wash mop sweep dust trim cut mix charge wrap book fan dress copy hand back peel ' +
  'push pull swing head rent rest pump tune test stretch work exercise train load chop fold replace measure sleep study phone fax pop do',
)
const BE_EN = set('is are was were be been has have had')
const BEFORE_VERB_EN = set('to must should gotta')
/** "I call", "to buy", "a walk" */
const NOT_BEFORE_TASK_EN = set('i you he she we they it to of for with can could would may might did does do will not')
const ONLY_FUTURE = set('manana proximo proxima')
const FUTURE_TIMES = set('hoy manana lunes martes miercoles jueves viernes sabado domingo proximo proxima luego despues finde')
const TIME_STARTS = set('el la este esta los las this next on by at in')
const FORGETS = set('forget olvidar olvidarme olvidarse olvidarnos olvides olvide olviden')
const NEVER = set('never nunca jamas')
const FACTS = set('que that')
const ETCETERA = set('etc etcetera')
const TITLES = ['things to', 'things for the', 'things for my', 'things for our', 'stuff for the', 'stuff to', 'cosas que', 'cosas por', 'cosas para', 'to do', 'por hacer']
const AT_THE_END = [['on', 'the', 'way'], ['por', 'favor'], ['please']]
const NEXT = set('this next proximo proxima')
const NOT_IN_ITEM = set('el la los las mi mis tu tus su sus nuestro nuestra nuestros nuestras the my your his her our their')
