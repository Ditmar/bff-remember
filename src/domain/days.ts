import { addMonths } from './warranty.ts'

export const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const
export type Weekday = (typeof weekdays)[number]

const DAY = 86_400_000

export const weekdayOf = (day: string): Weekday => weekdays[new Date(day).getUTCDay()]!

/** Days as 2027-01-06. The months go first: a month and a day from January 31st is March 1st. */
export function shiftDay(from: string, { months = 0, days = 0, weekday }: { months?: number; days?: number; weekday?: Weekday | undefined }): { date: string; weekday: Weekday } {
  let time = Date.parse(addMonths(from, months)) + days * DAY
  if (weekday) time += ((weekdays.indexOf(weekday) - new Date(time).getUTCDay() + 7) % 7) * DAY
  const date = new Date(time).toISOString().slice(0, 10)
  return { date, weekday: weekdayOf(date) }
}
