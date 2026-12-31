import { classify } from '../intents/classify.ts'
import { isQuestion } from '../intents/questions.ts'
import { sentencesOf, tokenize } from '../intents/text.ts'
import type { MentionedDate } from '../memory.ts'

export type AssistantLanguage = 'es' | 'en'
export type Period = 'today' | 'tomorrow' | 'week' | 'overdue' | 'any'

/** What the rules understand, or that they don't. Only what is clear is not for the AI. */
export type Route =
  | { to: 'save'; checklist?: string[]; person?: string }
  | { to: 'remind'; due: MentionedDate }
  | { to: 'pending'; period: Period }
  /** To look for it: enough if only one thing is found. */
  | { to: 'search' }
  | { to: 'agent' }

const AGENT: Route = { to: 'agent' }

const pending: Record<AssistantLanguage, RegExp> = {
  es: /^(?:que|cuales|dime|muestrame)(?: (?:cosas|tareas|pendientes|recordatorios))*(?: (?:son|es|tengo|hay|me falta|me queda|estan))?(?: (?:mis|las|los|lo))?(?: (?:pendientes?|tareas|recordatorios|cosas))?(?: (?:por|que|para))?(?: hacer)?(?: (?:para|de))? ?(hoy|manana|esta semana|la semana|vencid[oa]s?|atrasad[oa]s?)?$/,
  en: /^(?:what|which|tell me|show me)(?: (?:things|tasks|reminders|to dos))?(?: (?:do i have|is|are|have i got))?(?: (?:my|the))?(?: (?:left|pending|due|overdue|tasks|reminders))*(?: to do)?(?: (?:for|on))? ?(today|tomorrow|this week|overdue)?$/,
}
/** The words that make it a list of things to do, and not "what is there today". */
const isAboutTasks: Record<AssistantLanguage, RegExp> = {
  es: /\b(?:pendientes?|tareas?|recordatorios?|por hacer|que hacer|tengo (?:para )?(?:hoy|manana|esta semana)|me (?:falta|queda))\b/,
  en: /\b(?:tasks?|reminders?|to do|pending|due|overdue|have (?:today|tomorrow|this week))\b/,
}
const periods: Record<string, Period> = {
  hoy: 'today', today: 'today', manana: 'tomorrow', tomorrow: 'tomorrow', 'esta semana': 'week', 'la semana': 'week', 'this week': 'week', overdue: 'overdue',
}
const reminds: Record<AssistantLanguage, RegExp> = {
  es: /^(?:por favor )?(?:recuerdame|recordame|recuerdeme|avisame|haceme acuerdo|hazme acuerdo)\b/,
  en: /^(?:please )?(?:remind me|let me know)\b/,
}
/** More than an errand on a date: it depends on something, repeats, or there are two of them. */
const isMore: Record<AssistantLanguage, RegExp> = {
  es: /\b(?:antes|despues|cuando|cada|todos|todas|si|siempre|garantia|vence|venza|luego|tambien|ademas|busca|revisa)\b/,
  en: /\b(?:before|after|when|every|each|if|always|warranty|expires?|then|also|find|check)\b/,
}
/** Statements about how things are: what people save, and never something asked to an assistant. */
const states: Record<AssistantLanguage, RegExp> = {
  es: /^(?:(?:el|la|los|las|mi|mis|nuestr[oa]s?|un|una) .+ (?:esta|estan|es|son|vence|cuesta|cumple|vive|tiene|se llama|quedo)\b|(?:(?:le |les |lo |la |los |las |ya |ayer |hoy )*(?:deje|guarde|puse|preste|compre|pague|debo|estacione|devolvi)\b)).+/,
  en: /^(?:(?:the|my|our|a) .+ (?:is|are|expires|costs|lives|has)\b|i (?:left|put|kept|lent|bought|paid|owe|parked|returned)\b).+/,
}
const MOST_WORDS_TO_SEARCH = 12
const searches: Record<AssistantLanguage, RegExp> = {
  es: /^(?:y )?(?:donde|quien|a quien|cual|cuando|que (?:numero|clave|dia|fecha))\b/,
  en: /^(?:and )?(?:where|who|which|when|what (?:number|password|day|date))\b/,
}
/** Questions with a calculation, a comparison or more than one answer. */
const thinks: Record<AssistantLanguage, RegExp> = {
  es: /\b(?:cuant[oa]s?|falta|entre|ultim[oa]|primer[oa]?|mas|menos|todos|todas|y (?:cuando|donde|quien|cual)|garantia|vence|venza)\b/,
  en: /\b(?:how|between|last|latest|first|more|less|all|every|and (?:when|where|who|which)|warranty|expires?)\b/,
}

/**
 * Which way a message goes. `mentioned`: the date that the phone read in it. `isReply`: something
 * was said before in the conversation, so it may not be understood alone.
 */
export function routeOf(text: string, language: AssistantLanguage, { mentioned = null, isReply = false }: { mentioned?: MentionedDate | null; isReply?: boolean } = {}): Route {
  const tokens = tokenize(text)
  const sentences = sentencesOf(tokens)
  const plain = tokens.filter(({ kind }) => kind !== 'sign' && kind !== 'line').map(({ plain }) => plain).join(' ')
  const asks = sentences.some((sentence) => isQuestion(tokens, sentence))

  const period = isAboutTasks[language].test(plain) ? pending[language].exec(plain) : null
  if (period) return { to: 'pending', period: periods[period[1] ?? ''] ?? (period[1] ? 'overdue' : 'any') }
  // "The second one", "yes, at five".
  if (isReply) return AGENT

  if (asks) {
    const isSimple = sentences.length === 1 && plain.split(' ').length <= MOST_WORDS_TO_SEARCH && searches[language].test(plain) && !thinks[language].test(plain) && !mentioned
    return isSimple ? { to: 'search' } : AGENT
  }
  const { intent, entities } = classify(text, language)
  if (intent === 'CREATE_CHECKLIST' && !mentioned) return { to: 'save', checklist: entities.map(({ text }) => text) }
  if (intent === 'CREATE_CONTACT') return { to: 'save', person: entities.find(({ type }) => type === 'person')!.text }
  if (sentences.length !== 1) return AGENT
  if (reminds[language].test(plain)) return mentioned && !isMore[language].test(plain) ? { to: 'remind', due: mentioned } : AGENT
  // "Tomorrow I have the dentist" may be to remember, or to be reminded.
  if (states[language].test(plain) && !mentioned) return { to: 'save' }
  return AGENT
}
