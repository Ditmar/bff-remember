import { shiftDay, type Weekday, weekdayOf } from './days.ts'
import { AppError } from './errors.ts'
import { dayIn, instantAt, localTime } from './zones.ts'

/** Something to do on some days of the week, at the time of `dueAt`, that is always the next one. */
export interface Repeat {
  /** From Monday to Sunday, once each. */
  days: Weekday[]
  /** The last day that can have one, such as 2027-03-30. */
  until: string
  /** Where those days and that time are. */
  timeZone: string
  /** The one that was done last, to be able to undo it. */
  last: Date | null
}

export interface Length {
  count: number
  unit: 'day' | 'week' | 'month'
}

/** `until` wins over `lasts`. Without either, it lasts as usual. */
export interface RepeatInput {
  days: Weekday[]
  until?: string | undefined
  lasts?: Length | undefined
  timeZone: string
}

interface Moment {
  dueAt: Date
  hasTime: boolean
}

/** When nobody says for how long. Better too long, that is seen and can be stopped, than reminders that end without a word. */
export const USUAL_LENGTH: Length = { count: 3, unit: 'month' }

export const mondayFirst = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const satisfies Weekday[]

/** The last day of something that starts on `first`: a week from Monday ends on Sunday. */
export function lastDay(first: string, { count, unit }: Length): string {
  const { date } = shiftDay(first, unit === 'month' ? { months: count } : { days: count * (unit === 'week' ? 7 : 1) })
  return shiftDay(date, { days: -1 }).date
}

/** The next ones after an instant, from the one of `dueAt` on. */
export function occurrences({ dueAt, hasTime }: Moment, { days, until, timeZone }: Pick<Repeat, 'days' | 'until' | 'timeZone'>, after: Date, most: number): Date[] {
  const written = localTime(dueAt, timeZone)
  const [first, hours, minutes] = [written.slice(0, 10), Number(written.slice(11, 13)), Number(written.slice(14, 16))]
  const from = dayIn(after, timeZone)
  const found: Date[] = []
  for (let day = from > first ? from : first; day <= until && found.length < most; day = shiftDay(day, { days: 1 }).date) {
    if (!days.includes(weekdayOf(day))) continue
    // By the clocks of that place, that a change of time moves. Without a time, the last millisecond of the day.
    const at = hasTime
      ? new Date(instantAt(day, hours, timeZone).getTime() + minutes * 60_000)
      : new Date(instantAt(shiftDay(day, { days: 1 }).date, 0, timeZone).getTime() - 1)
    if (at > after) found.push(at)
  }
  return found
}

/** The rule as it is kept, and its first one: a series "from Monday to Friday" that is asked for on a Saturday starts on Monday. */
export function startSeries(moment: Moment, { days, until, lasts, timeZone }: RepeatInput, now: Date): { dueAt: Date; repeat: Repeat } {
  const rule = { days: mondayFirst.filter((day) => days.includes(day)), timeZone }
  const [dueAt] = rule.days.length ? occurrences(moment, { ...rule, until: until ?? '9999-12-31' }, now, 1) : []
  if (!dueAt) {
    const message = 'None of those days is before the end of the series.'
    throw new AppError('invalid_input', message, { 'task.repeat': message })
  }
  return { dueAt, repeat: { ...rule, until: until ?? lastDay(dayIn(dueAt, timeZone), lasts ?? USUAL_LENGTH), last: null } }
}

export const isSameRule = (a: Repeat, b: RepeatInput): boolean =>
  a.timeZone === b.timeZone && a.days.length === new Set(b.days).size && a.days.every((day) => b.days.includes(day)) &&
  b.lasts === undefined && (b.until === undefined || a.until === b.until)
