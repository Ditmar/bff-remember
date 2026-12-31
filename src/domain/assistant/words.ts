import type { Period, AssistantLanguage } from './route.ts'

/** What the assistant says without an AI. */
export const words = {
  es: {
    found: 'Encontré esto:', nothingFound: 'No tengo nada guardado sobre eso.', saved: 'Guardado.', reminder: (when: string) => `Listo. Te avisaré ${when.replace(/\.$/, '')}.`,
    waits: 'Mira lo que va a cambiar y acéptalo para guardarlo.', notSaved: 'No he guardado nada.',
    unavailable: 'Ahora mismo no puedo hacer eso. No he cambiado nada: inténtalo más tarde o escríbelo de otra forma.',
    halfway: 'No pude terminar todo. Esto es lo que quedó hecho:', failed: 'No se pudo guardar. No he cambiado nada.',
    pending: { today: 'Para hoy tienes:', tomorrow: 'Para mañana tienes:', week: 'Para los próximos siete días tienes:', overdue: 'Se te pasó:', any: 'Tienes pendiente:' } satisfies Record<Period, string>,
    nothingPending: { today: 'No tienes nada para hoy.', tomorrow: 'No tienes nada para mañana.', week: 'No tienes nada para los próximos siete días.', overdue: 'No tienes nada atrasado.', any: 'No tienes nada pendiente.' } satisfies Record<Period, string>,
    hello: 'Hola. ¿Qué quieres guardar, recordar o buscar?', thanks: 'De nada.',
    help: 'Guardo lo que me cuentas, te aviso cuando toca y busco lo que ya guardaste. Por ejemplo: «El pasaporte está en el cajón», «Recuérdame pagar la luz mañana» o «¿Dónde está el pasaporte?».',
    ask: '¿A qué te refieres? Dime de qué se trata y lo hago.',
    accepted: 'Listo, ya está guardado.', rejected: 'De acuerdo, no he cambiado nada.', tooLate: 'Ya pasó el tiempo para aceptarlo. Pídemelo otra vez.', cantOpen: 'Por aquí todavía no puedo abrir archivos ni audios. Escríbeme lo que necesitas.',
    more: (count: number) => `Y ${count} más.`, allDay: 'todo el día', noDate: 'sin fecha',
  },
  en: {
    found: 'I found this:', nothingFound: "I don't have anything saved about that.", saved: 'Saved.', reminder: (when: string) => `Done. I will remind you ${when}.`,
    waits: 'Look at what is going to change and accept it to save it.', notSaved: "I haven't saved anything.",
    unavailable: "I can't do that right now. I haven't changed anything: try later, or say it in another way.",
    halfway: "I couldn't finish everything. This is what was done:", failed: "It couldn't be saved. I haven't changed anything.",
    pending: { today: 'For today you have:', tomorrow: 'For tomorrow you have:', week: 'For the next seven days you have:', overdue: 'You missed:', any: 'You have to do:' } satisfies Record<Period, string>,
    nothingPending: { today: 'You have nothing for today.', tomorrow: 'You have nothing for tomorrow.', week: 'You have nothing for the next seven days.', overdue: 'You have nothing overdue.', any: 'You have nothing to do.' } satisfies Record<Period, string>,
    hello: 'Hello. What do you want to save, remember or find?', thanks: "You're welcome.",
    help: 'I save what you tell me, warn you when it is time and find what you saved. For example: “The passport is in the drawer”, “Remind me to pay the electricity tomorrow” or “Where is the passport?”.',
    ask: 'What do you mean? Tell me what it is about and I will do it.',
    accepted: 'Done, it is saved.', rejected: "All right, I haven't changed anything.", tooLate: 'It is too late to accept it. Ask me again.', cantOpen: "I can't open files or audio here yet. Write what you need.",
    more: (count: number) => `And ${count} more.`, allDay: 'all day', noDate: 'no date',
  },
} satisfies Record<AssistantLanguage, unknown>

/** Such as "miércoles, 6 de enero, 9:00". */
export function showDate(at: Date, hasTime: boolean, language: AssistantLanguage, timeZone: string): string {
  return new Intl.DateTimeFormat(language === 'es' ? 'es-BO' : 'en-US', {
    timeZone, weekday: 'long', day: 'numeric', month: 'long', ...(hasTime && { hour: 'numeric', minute: '2-digit' }),
  }).format(at)
}

/** The person quotes themselves: "saved" in there is not something that the assistant says that it did. */
const QUOTED = /«[^»]*»|“[^”]*”|"[^"]*"/g
const claims: Record<AssistantLanguage, RegExp> = {
  es: /\b(?:he (?:guardado|creado|anotado|programado|agendado|actualizado|cambiado|marcado|registrado)|(?:qued[oó]|queda|ya est[aá]) (?:guardad|cread|anotad|programad|agendad|actualizad|marcad|registrad)[oa]|te (?:avisar[eé]|recordar[eé])|(?:guard[eé]|anot[eé]|cre[eé]|program[eé]|agend[eé]|actualic[eé]|marqu[eé]|registr[eé]) (?:el|la|tu|un|una) (?:recordatorio|recuerdo|nota|aviso|tarea|lista|dato))(?!\p{L})/iu,
  en: /\b(?:i(?:'ve| have) (?:saved|created|noted|scheduled|updated|changed|marked)|i (?:saved|created|scheduled|updated|marked) (?:the|your|a|it)|(?:has been|is now) (?:saved|created|scheduled|updated|marked)|i(?:'ll| will) remind you)(?!\p{L})/iu,
}

/** Whether it says that something was written. It can only say so if it was. */
export const claimsToHaveWritten = (text: string, language: AssistantLanguage): boolean => claims[language].test(text.replace(QUOTED, ''))
