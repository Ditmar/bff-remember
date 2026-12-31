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
  /** Nothing about their things: a greeting, or what this is for. */
  | { to: 'chat'; about: 'hello' | 'thanks' | 'help' }
  /** An order that doesn't say about what, with nothing before it. */
  | { to: 'ask' }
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
/** Anywhere in it: they want to be warned, so saving it without a date is not enough. */
const wantsWarning: Record<AssistantLanguage, RegExp> = {
  es: /\b(?:recuerda|recorda|recuerde|avisa|avise)(?:me|nos)(?:l[oa]s?)?\b|\b(?:haceme|hazme|haznos) acuerdo\b/,
  en: /\b(?:remind (?:me|us)|let (?:me|us) know)\b/,
}
const chats: Record<AssistantLanguage, Record<'hello' | 'thanks' | 'help', RegExp>> = {
  es: {
    hello: /^(?:hola|holas|buenas|buen dia|buenos dias|buenas tardes|buenas noches|que tal)(?: (?:recuerda|que tal|buenas|buen dia|buenos dias|buenas tardes|buenas noches|como estas))*$/,
    thanks: /^(?:muchas |mil |ok |listo |perfecto )*(?:gracias|agradecid[oa])$/,
    help: /^(?:ayuda|que (?:puedes|podes|sabes) hacer|como (?:funcionas|te uso)|para que sirves|en que me (?:puedes|podes) ayudar)$/,
  },
  en: {
    hello: /^(?:hello|hi|hey|good (?:morning|afternoon|evening))(?: (?:there|recuerda|how are you))*$/,
    thanks: /^(?:ok |great |perfect |many )*(?:thanks|thank you)(?: (?:a lot|so much|very much))?$/,
    help: /^(?:help|what can you do|how do you work|what are you for|how can you help me)$/,
  },
}
/** "Mark it as done", "remind me at five": what is missing is what. */
const lacksWhat: Record<AssistantLanguage, RegExp> = {
  es: /^(?:por favor )?(?:(?:marca|anota|apunta|guarda|agenda|cambia|corrige|completa)l[oa]s?(?: (?:como (?:hech|pagad|list|terminad|completad)[oa]s?|para (?:el|la|mi) \w+|ya|por favor|porfa))*|(?:recuerdame|recordame|avisame|recuerdanos|avisanos)(?:l[oa]s?)?(?: (?:hoy|manana|(?:el )?(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo)|a las? \d[\d ]*(?:am|pm)?|(?:de|en|por) la (?:manana|tarde|noche)|por favor|porfa))*)$/,
  en: /^(?:please )?(?:(?:mark|write|note|save|change|correct|complete) (?:it|that|this|them)(?: (?:down|as (?:done|paid|finished|completed)|for the \w+|please))*|remind (?:me|us)(?: (?:today|tomorrow|(?:on )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|at \d[\d ]*(?:am|pm)?|please))*)$/,
}
/** More than an errand on a date: it depends on something, repeats, or there are two of them. */
const isMore: Record<AssistantLanguage, RegExp> = {
  es: /\b(?:antes|despues|cuando|cada|todos|todas|si|siempre|garantia|vence|venza|luego|tambien|ademas|busca|revisa)\b/,
  en: /\b(?:before|after|when|every|each|if|always|warranty|expires?|then|also|find|check)\b/,
}
/** On some days of the week, again and again. */
const repeats: Record<AssistantLanguage, RegExp> = {
  es: /\b(?:de (?:lunes|martes|miercoles|jueves|viernes|sabado|domingo) a (?:lunes|martes|miercoles|jueves|viernes|sabado|domingo)|los (?:lunes|martes|miercoles|jueves|viernes|sabados?|domingos?)|(?:todos los|todas las|cada) (?:dias?|noches?|mananas?|tardes?|semanas?|mes(?:es)?|lunes|martes|miercoles|jueves|viernes|sabados?|domingos?)|a diario|diariamente|entre semana|(?:los )?fines de semana)\b/,
  en: /\b(?:(?:from )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday) (?:to|through) (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:mondays|tuesdays|wednesdays|thursdays|fridays|saturdays|sundays|weekdays|weekends)|(?:every|each) (?:day|night|morning|afternoon|evening|week|month|weekday|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|daily)\b/,
}
/** "Debo ejercitar" is something to do, and "debo 50 a Juan" is not. */
const owes = /^debo\b/
/**
 * Statements about how things are: what people save, and never something asked to an assistant.
 * Not what they paid, bought or gave back: it may be the end of something that they had to do.
 */
const states: Record<AssistantLanguage, RegExp> = {
  es: /^(?:(?:el|la|los|las|mi|mis|nuestr[oa]s?|un|una) .+ (?:esta|estan|es|son|vence|cuesta|cumple|vive|tiene|se llama|quedo)\b|(?:(?:le |les |lo |la |los |las |ayer |hoy )*(?:deje|guarde|puse|preste|debo|estacione)\b)).+/,
  en: /^(?:(?:the|my|our|a) .+ (?:is|are|expires|costs|lives|has)\b|i (?:left|put|kept|lent|owe|parked)\b).+/,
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

/** Whether there is a question in it. */
export function asksSomething(text: string): boolean {
  const tokens = tokenize(text)
  return sentencesOf(tokens).some((sentence) => isQuestion(tokens, sentence))
}

/**
 * Which way a message goes. `mentioned`: the date that the phone read in it. `isReply`: something
 * was asked before in the conversation, so it may not be understood alone. `isFirst`: nothing was said.
 */
export function routeOf(text: string, language: AssistantLanguage, { mentioned = null, isReply = false, isFirst = !isReply }: { mentioned?: MentionedDate | null; isReply?: boolean; isFirst?: boolean } = {}): Route {
  const tokens = tokenize(text)
  const sentences = sentencesOf(tokens)
  const plain = tokens.filter(({ kind }) => kind !== 'sign' && kind !== 'line').map(({ plain }) => plain).join(' ')
  const asks = sentences.some((sentence) => isQuestion(tokens, sentence))

  const period = isAboutTasks[language].test(plain) ? pending[language].exec(plain) : null
  if (period) return { to: 'pending', period: periods[period[1] ?? ''] ?? (period[1] ? 'overdue' : 'any') }
  // "The second one", "yes, at five".
  if (isReply) return AGENT
  for (const about of ['hello', 'thanks', 'help'] as const) if (chats[language][about].test(plain)) return { to: 'chat', about }
  if (lacksWhat[language].test(plain)) return isFirst ? { to: 'ask' } : AGENT

  if (asks) {
    const isSimple = sentences.length === 1 && plain.split(' ').length <= MOST_WORDS_TO_SEARCH && searches[language].test(plain) && !thinks[language].test(plain) && !mentioned
    return isSimple ? { to: 'search' } : AGENT
  }
  if (wantsWarning[language].test(plain)) {
    return sentences.length === 1 && mentioned && reminds[language].test(plain) && !isMore[language].test(plain) && !repeats[language].test(plain) ? { to: 'remind', due: mentioned } : AGENT
  }
  const { intent, entities } = classify(text, language)
  if (intent === 'CREATE_CHECKLIST' && !mentioned) return { to: 'save', checklist: entities.map(({ text }) => text) }
  if (intent === 'CREATE_CONTACT') return { to: 'save', person: entities.find(({ type }) => type === 'person')!.text }
  if (sentences.length !== 1) return AGENT
  // "Tomorrow I have the dentist" may be to remember, or to be reminded.
  if (states[language].test(plain) && !mentioned && !(owes.test(plain) && repeats[language].test(plain))) return { to: 'save' }
  return AGENT
}
