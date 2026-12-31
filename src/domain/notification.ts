import { dayIn, dayOfEnd, instantAt } from './zones.ts'

/** `due`: the date of something to do. `warranty`: it ends soon. */
export type NotificationKind = 'due' | 'warranty'

/** When something with a day and no time is announced. The same as in the app. */
export const MORNING = 9
/** After this, it is not announced any more: the server was down, or the date was in the past. */
export const TOO_LATE = 2 * 60 * 60_000

/** With a time, that instant for everyone. Without it, at nine in the morning of whoever gets it. */
export const alertTime = (dueAt: Date, hasTime: boolean, timeZone: string): Date =>
  hasTime ? dueAt : instantAt(dayOfEnd(dueAt), MORNING, timeZone)

export const WARRANTY_DAYS = 30
const EVENING = 21

/** Whether to say now that a warranty ends on that day (2028-01-03): once, in its last month, and never at night. */
export function isWarrantyTime(until: string, now: Date, timeZone: string): boolean {
  const today = dayIn(now, timeZone)
  const from = new Date(Date.parse(until) - WARRANTY_DAYS * 86_400_000).toISOString().slice(0, 10)
  return today >= from && today <= until && now >= instantAt(today, MORNING, timeZone) && now < instantAt(today, EVENING, timeZone)
}

/** What it says of a thing, for who wants to read it. */
export function warrantyWords(language: string, name: string | null, until: string): string {
  const day = new Intl.DateTimeFormat(language === 'es' ? 'es' : 'en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(until))
  if (language === 'es') return name ? `${name}: la garantía vence el ${day}.` : `Una garantía vence el ${day}.`
  return name ? `${name}: the warranty ends on ${day}.` : `A warranty ends on ${day}.`
}

const words: Record<'es' | 'en', Record<NotificationKind, { title: string; body: string }>> = {
  es: {
    due: { title: 'Recordatorio', body: 'Tienes algo pendiente en un espacio compartido.' },
    warranty: { title: 'Garantía', body: 'Una garantía vence pronto.' },
  },
  en: {
    due: { title: 'Reminder', body: 'There is something to do in a shared space.' },
    warranty: { title: 'Warranty', body: 'A warranty ends soon.' },
  },
}
const LONGEST = 200

/** What a locked phone shows. Without `content`, nothing of the memory. */
export function wordsFor(kind: NotificationKind, language: string, content: string | null): { title: string; body: string } {
  const { title, body } = words[language === 'es' ? 'es' : 'en'][kind]
  if (content === null) return { title, body }
  const letters = Array.from(content)
  return { title, body: letters.length > LONGEST ? `${letters.slice(0, LONGEST).join('').trimEnd()}…` : content }
}
