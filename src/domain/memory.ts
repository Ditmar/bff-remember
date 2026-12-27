import { AppError } from './errors.ts'
import type { Language } from './language.ts'
import type { Photo } from './photo.ts'

export interface Task {
  dueAt: Date | null
  completedAt: Date | null
}

export interface Memory {
  id: string
  userId: string
  /** The person's own words. Never rewritten. */
  text: string
  person: string | null
  place: string | null
  item: string | null
  task: Task | null
  /** Null for memories saved before the app said it: the server's default language is used. */
  language: Language | null
  /** The oldest first. */
  photos: Photo[]
  indexed: boolean
  createdAt: Date
  updatedAt: Date
}

export interface MemoryInput {
  text: string
  person?: string | null | undefined
  place?: string | null | undefined
  item?: string | null | undefined
  task?: { dueAt: Date | null } | null | undefined
  language?: Language | undefined
}

export type MemoryChanges = { [K in keyof MemoryInput]?: MemoryInput[K] | undefined }

export function createMemory(id: string, userId: string, input: MemoryInput, now: Date): Memory {
  if (input.task?.dueAt) requireFutureDate(input.task.dueAt, now)
  return {
    id,
    userId,
    text: input.text,
    person: input.person ?? null,
    place: input.place ?? null,
    item: input.item ?? null,
    task: input.task ? { dueAt: input.task.dueAt, completedAt: null } : null,
    language: input.language ?? null,
    photos: [],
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
    updatedAt: now,
  }
  if (changes.task === null) {
    edited.task = null
  } else if (changes.task) {
    const { dueAt } = changes.task
    // An overdue task can still be edited as long as its date stays the same.
    const dateChanged = dueAt?.getTime() !== current.task?.dueAt?.getTime()
    if (dueAt && dateChanged) requireFutureDate(dueAt, now)
    edited.task = { dueAt, completedAt: current.task?.completedAt ?? null }
  }
  return edited
}

export function setCompleted(current: Memory, completed: boolean, now: Date): Memory {
  if (!current.task) throw new AppError('not_a_task', "This memory isn't marked as a to-do.")
  const completedAt = completed ? (current.task.completedAt ?? now) : null
  return { ...current, task: { ...current.task, completedAt }, updatedAt: now }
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
