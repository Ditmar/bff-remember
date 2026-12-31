import { AppError } from './errors.ts'
import type { Document, Reading } from './document.ts'
import type { Fact } from './fact.ts'
import type { Language } from './language.ts'
import { type Audience, EVERYONE } from './permissions.ts'
import type { Photo } from './photo.ts'
import { isSameRule, occurrences, type Repeat, type RepeatInput, startSeries } from './repeat.ts'

export interface Task {
  /** Without a time, the last millisecond of the day on the phone, so that it is not overdue before. */
  dueAt: Date | null
  /** Always false without a date. */
  hasTime: boolean
  /** Of a series, when its last one was done. */
  completedAt: Date | null
  /** Null: it is only once. */
  repeat: Repeat | null
}

/** The day that the words of a memory are about, such as "tomorrow". Only the app can tell: it knows the time zone. */
export interface MentionedDate {
  /** It can be in the past. Without a time, the last millisecond of the day on the phone, as in a task. */
  at: Date
  hasTime: boolean
}

export interface ChecklistItem {
  /** Made by the app, so that trying again never adds it twice. Only unique within its memory. */
  id: string
  text: string
  completedAt: Date | null
}

export const MAX_CHECKLIST_ITEMS = 50
export const MAX_CHECKLIST_ITEM_LENGTH = 120

/** Where a memory comes from. `id`: the one of the message, in a channel. */
export interface MemorySource {
  type: string
  id: string | null
}

export const FROM_APP: MemorySource = { type: 'app', id: null }

export interface Memory {
  id: string
  /** Who wrote it. */
  userId: string
  spaceId: string
  audience: Audience
  /** The customer of a company that it is about. */
  customerId: string | null
  /** The person's own words. Never rewritten. */
  text: string
  person: string | null
  place: string | null
  item: string | null
  task: Task | null
  /** Only to find it when asking about a day: it is not something to do and nobody is reminded. */
  mentionedDate: MentionedDate | null
  /** Null for memories saved before the app said it: the server's default language is used. */
  language: Language | null
  /** The oldest first. */
  photos: Photo[]
  documents: Document[]
  /** Of its photos and documents, those that were or will be read. */
  readings: Reading[]
  /** In the order of the person. It is not searched, so changing it computes no vector. */
  checklist: ChecklistItem[]
  /** What was read in it, also what was rejected. */
  facts: Fact[]
  source: MemorySource
  /** Grows when the content changes. */
  revision: number
  indexed: boolean
  createdAt: Date
  updatedAt: Date
}

export interface MemoryInput {
  text: string
  person?: string | null | undefined
  place?: string | null | undefined
  item?: string | null | undefined
  /** Apps from before dates without a time don't send `hasTime`. */
  task?: { dueAt: Date | null; hasTime?: boolean | undefined; /** Without it, an edit leaves it as it was. */ repeat?: RepeatInput | null | undefined } | null | undefined
  /** The whole list: an item that is missing is removed. */
  checklist?: { id: string; text: string; completed: boolean }[] | undefined
  language?: Language | undefined
  mentionedDate?: MentionedDate | null | undefined
  audience?: Audience | undefined
  customerId?: string | null | undefined
  source?: MemorySource | undefined
}

export type MemoryChanges = { [K in keyof Omit<MemoryInput, 'source'>]?: MemoryInput[K] | undefined }

export function createMemory(
  id: string,
  { userId, spaceId }: { userId: string; spaceId: string },
  input: MemoryInput,
  now: Date,
): Memory {
  const series = input.task?.repeat ? seriesOf(input.task, input.task.repeat, now) : null
  if (input.task?.dueAt && !series) requireFutureDate(input.task.dueAt, now)
  return {
    id,
    userId,
    spaceId,
    audience: input.audience ?? EVERYONE,
    customerId: input.customerId ?? null,
    text: input.text,
    person: input.person ?? null,
    place: input.place ?? null,
    item: input.item ?? null,
    task: input.task ? { dueAt: input.task.dueAt, hasTime: hasTime(input.task), completedAt: null, repeat: null, ...series } : null,
    mentionedDate: input.mentionedDate ?? null,
    language: input.language ?? null,
    photos: [],
    documents: [],
    readings: [],
    checklist: listOf(input.checklist ?? [], [], now),
    facts: [],
    source: input.source ?? FROM_APP,
    revision: 1,
    indexed: false,
    createdAt: now,
    updatedAt: now,
  }
}

export function editMemory(current: Memory, changes: MemoryChanges, now: Date): Memory {
  const edited: Memory = {
    ...current,
    text: changes.text ?? current.text,
    person: changes.person === undefined ? current.person : changes.person,
    place: changes.place === undefined ? current.place : changes.place,
    item: changes.item === undefined ? current.item : changes.item,
    language: changes.language ?? current.language,
    audience: changes.audience ?? current.audience,
    customerId: changes.customerId === undefined ? current.customerId : changes.customerId,
    checklist: changes.checklist ? listOf(changes.checklist, current.checklist, now) : current.checklist,
    updatedAt: now,
  }
  if (changes.mentionedDate !== undefined) edited.mentionedDate = changes.mentionedDate
  // The date of other words. An app from before this field changes the text without saying anything of it.
  else if (edited.text !== current.text) edited.mentionedDate = null
  if (changes.task === null) {
    edited.task = null
  } else if (changes.task) {
    const { dueAt, repeat } = changes.task
    const before = current.task?.repeat ?? null
    // An overdue task can still be edited as long as its date stays the same.
    const dateChanged = dueAt?.getTime() !== current.task?.dueAt?.getTime()
    const series = repeat && (dateChanged || !before || !isSameRule(before, repeat)) ? seriesOf(changes.task, repeat, now) : null
    if (dueAt && dateChanged && !series) requireFutureDate(dueAt, now)
    edited.task = {
      dueAt,
      // An app that doesn't know about it and sends the same date has not changed it.
      hasTime: hasTime(changes.task, dateChanged || !current.task ? true : current.task.hasTime),
      completedAt: current.task?.completedAt ?? null,
      repeat: repeat === null || !dueAt ? null : before,
      // It has ones to do again.
      ...(series && { ...series, completedAt: null }),
    }
  }
  return edited
}

function seriesOf(task: NonNullable<MemoryInput['task']>, repeat: RepeatInput, now: Date): { dueAt: Date; repeat: Repeat } {
  if (!task.dueAt) {
    const message = 'A series needs a date to start.'
    throw new AppError('invalid_input', message, { 'task.repeat': message })
  }
  return startSeries({ dueAt: task.dueAt, hasTime: hasTime(task) }, repeat, now)
}

function hasTime(task: NonNullable<MemoryInput['task']>, missing = true): boolean {
  return task.dueAt !== null && (task.hasTime ?? missing)
}

/** An item that was already done keeps when. */
function listOf(items: NonNullable<MemoryInput['checklist']>, current: ChecklistItem[], now: Date): ChecklistItem[] {
  const before = new Map(current.map(({ id, completedAt }) => [id, completedAt]))
  return items.map(({ id, text, completed }) => ({ id, text, completedAt: completed ? (before.get(id) ?? now) : null }))
}

export function sameChecklist(a: ChecklistItem[], b: ChecklistItem[]): boolean {
  return (
    a.length === b.length &&
    a.every(({ id, text, completedAt }, index) => {
      const other = b[index]
      return other?.id === id && other.text === text && other.completedAt?.getTime() === completedAt?.getTime()
    })
  )
}

/**
 * In a series, it is about the next one only: the date goes on to the one after it, and those that were
 * missed are left behind. `seen`: the date that the person saw. If it is no longer that one, it was
 * already done, so trying again never does two. It returns the same memory if nothing changes.
 */
export function setCompleted(current: Memory, completed: boolean, now: Date, seen?: Date | null): Memory {
  if (!current.task) throw new AppError('not_a_task', "This memory isn't marked as a to-do.")
  if (current.task.repeat) return setNextCompleted(current, current.task, current.task.repeat, completed, now, seen)
  const completedAt = completed ? (current.task.completedAt ?? now) : null
  return { ...current, task: { ...current.task, completedAt }, updatedAt: now }
}

function setNextCompleted(current: Memory, task: Task, repeat: Repeat, completed: boolean, now: Date, seen?: Date | null): Memory {
  const { dueAt, hasTime, completedAt } = task
  const change = (changes: Partial<Task>): Memory => ({ ...current, task: { ...task, ...changes }, updatedAt: now })
  if (!completed) {
    if (completedAt) return change({ completedAt: null })
    return repeat.last ? change({ dueAt: repeat.last, repeat: { ...repeat, last: null } }) : current
  }
  if (completedAt || !dueAt || (seen && seen.getTime() !== dueAt.getTime())) return current
  const [next] = occurrences({ dueAt, hasTime }, repeat, dueAt > now ? dueAt : now, 1)
  return next ? change({ dueAt: next, repeat: { ...repeat, last: dueAt } }) : change({ completedAt: now })
}

/** The text the vector is computed from: the original words plus the details. */
export function indexableContent(m: Pick<Memory, 'text' | 'person' | 'place' | 'item'>): string {
  return [m.text, m.person && `Person: ${m.person}`, m.place && `Place: ${m.place}`, m.item && `Item: ${m.item}`]
    .filter(Boolean)
    .join('\n')
}

function requireFutureDate(date: Date, now: Date): void {
  if (date <= now) {
    const message = 'Choose a future date and time.'
    throw new AppError('past_date', message, { 'task.dueAt': message })
  }
}
