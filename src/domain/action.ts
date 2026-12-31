import { createHash } from 'node:crypto'
import type { Memory } from './memory.ts'
import type { Repeat } from './repeat.ts'

/**
 * `proposed`: waits for the person. `accepted`: they said yes, or it didn't need it,
 * and it is being done. Nothing changes after the others.
 */
export type ActionStatus = 'proposed' | 'accepted' | 'done' | 'failed' | 'cancelled' | 'expired'

/** What a memory says, as far as an AI can change it. */
export type Content = Pick<Memory, 'text' | 'person' | 'place' | 'item'> & {
  task: { dueAt: string | null; hasTime: boolean; /** Only of a series. */ repeat?: Pick<Repeat, 'days' | 'until'> } | null
  checklist: string[]
  visibility: 'space' | 'selected' | 'private'
}

/** Why it has to be asked. `shared`: others will see it. `replaces`: something that is there goes. */
export type Reason = 'shared' | 'replaces'

/** What the person sees before saying yes. */
export interface Proposal {
  why: Reason[]
  before: Content | null
  after: Content
}

/** Something that an AI asked to write. While it is not over it has what will be written; then, no words of anyone. */
export interface Action {
  id: string
  userId: string
  spaceId: string
  tool: string
  /** From whoever asks: the same one is the same request, however many times it comes. */
  key: string
  /** Such as `mcp`. */
  origin: string
  /** Of the tool and its arguments. */
  requestHash: string
  /** The arguments, as they came. Null when it is over. */
  args: unknown
  /** Null if it didn't have to be asked, and when it is over. */
  proposal: Proposal | null
  /** The `updatedAt` of the memory that it changes, when it was asked for. */
  version: Date | null
  status: ActionStatus
  needsConfirmation: boolean
  /** The code of why it failed. */
  error: string | null
  memoryId: string | null
  createdAt: Date
  expiresAt: Date
  confirmedAt: Date | null
  finishedAt: Date | null
}

const hash = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')

export const requestHash = (tool: string, input: unknown): string => hash(tool, input)

/** What the person says yes to: who, where, what, on which version and until when. It says no to anything else. */
export const fingerprintOf = ({ id, userId, spaceId, requestHash, version, expiresAt }: Action): string =>
  hash(id, userId, spaceId, requestHash, version, expiresAt)

export const contentOf = ({ text, person, place, item, task, checklist, audience }: Memory): Content => ({
  text, person, place, item,
  task: task && { dueAt: task.dueAt?.toISOString() ?? null, hasTime: task.hasTime, ...(task.repeat && { repeat: { days: task.repeat.days, until: task.repeat.until } }) },
  checklist: checklist.map(({ text }) => text),
  visibility: audience.visibility,
})
