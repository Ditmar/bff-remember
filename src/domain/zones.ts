/** Whether it is one of the names of the world, such as America/La_Paz. */
export function isTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: name })
    return true
  } catch {
    return false
  }
}

/** What the clocks of that zone say, as if it were UTC. */
function wallClock(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(at)
  const get = (type: string) => Number(parts.find((part) => part.type === type)!.value)
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'))
}

/** What the clocks say there, with its offset: 2027-01-04T10:00:00-04:00. */
export function localTime(at: Date, timeZone: string): string {
  const seconds = Math.floor(at.getTime() / 1000) * 1000
  const minutes = Math.round((wallClock(at, timeZone) - seconds) / 60_000)
  const two = (value: number) => String(Math.floor(value)).padStart(2, '0')
  const offset = Math.abs(minutes)
  return `${new Date(seconds + minutes * 60_000).toISOString().slice(0, 19)}${minutes < 0 ? '-' : '+'}${two(offset / 60)}:${two(offset % 60)}`
}

const INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/

/** The same data, with each instant as the clocks of that zone say it. */
export function inZone(value: unknown, timeZone: string): unknown {
  if (typeof value === 'string') return INSTANT.test(value) ? localTime(new Date(value), timeZone) : value
  if (Array.isArray(value)) return value.map((each) => inZone(each, timeZone))
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, inZone(each, timeZone)]))
}

/** The day it is there, as 2026-12-30. */
export const dayIn = (at: Date, timeZone: string): string => new Date(wallClock(at, timeZone)).toISOString().slice(0, 10)

/** The instant when the clocks of that zone say that hour of that day (2026-12-30). An hour that a change of time skips is the next one. */
export function instantAt(day: string, hour: number, timeZone: string): Date {
  const wanted = Date.parse(`${day}T00:00:00Z`) + hour * 3_600_000
  let at = wanted
  // Twice: the first guess can be at the other side of a change of time.
  for (let i = 0; i < 2; i++) at += wanted - wallClock(new Date(at), timeZone)
  return new Date(at)
}

/**
 * The day of a date without a time, that is the last millisecond of the day where
 * it was written. That place is known by the hour at which its day ends.
 */
export function dayOfEnd(lastMoment: Date): string {
  const midnight = lastMoment.getTime() + 1
  const hours = (midnight % 86_400_000) / 3_600_000
  const offset = hours <= 12 ? -hours : 24 - hours
  return new Date(lastMoment.getTime() + offset * 3_600_000).toISOString().slice(0, 10)
}
