import { dayOfEnd, instantAt } from './zones.ts'

/** `due`: the date of something to do. */
export type NotificationKind = 'due'

/** When something with a day and no time is announced. The same as in the app. */
export const MORNING = 9
/** After this, it is not announced any more: the server was down, or the date was in the past. */
export const TOO_LATE = 2 * 60 * 60_000

/** With a time, that instant for everyone. Without it, at nine in the morning of whoever gets it. */
export const alertTime = (dueAt: Date, hasTime: boolean, timeZone: string): Date =>
  hasTime ? dueAt : instantAt(dayOfEnd(dueAt), MORNING, timeZone)

const words: Record<'es' | 'en', Record<NotificationKind, { title: string; body: string }>> = {
  es: { due: { title: 'Recordatorio', body: 'Tienes algo pendiente en un espacio compartido.' } },
  en: { due: { title: 'Reminder', body: 'There is something to do in a shared space.' } },
}
const LONGEST = 200

/** What a locked phone shows. Without `content`, nothing of the memory. */
export function wordsFor(kind: NotificationKind, language: string, content: string | null): { title: string; body: string } {
  const { title, body } = words[language === 'es' ? 'es' : 'en'][kind]
  if (content === null) return { title, body }
  const letters = Array.from(content)
  return { title, body: letters.length > LONGEST ? `${letters.slice(0, LONGEST).join('').trimEnd()}…` : content }
}
