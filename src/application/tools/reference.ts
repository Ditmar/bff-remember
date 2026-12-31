import { z } from 'zod'
import type { Memory } from '../../domain/memory.ts'
import { mondayFirst } from '../../domain/repeat.ts'
import type { Members } from '../members.ts'
import type { Entered } from '../spaces.ts'

/** How much of a text goes in a list. The rest is asked for with its id. */
const EXCERPT = 400

export const uuid = z.uuid().toLowerCase()
export const moment = z.iso.datetime({ offset: true }).transform((value) => new Date(value))
export const limit = (usual: number) => z.int().min(1).max(20).default(usual)

/** A memory as an AI gets it: enough to answer, and its id to say where it comes from. */
export const referenceOutput = z.object({
  memoryId: z.string().describe('To cite it, or to ask for more'),
  text: z.string().describe('The exact words of the person, or a part of them'),
  isExcerpt: z.boolean().describe('true: there is more text'),
  person: z.string().nullable(),
  place: z.string().nullable(),
  item: z.string().nullable(),
  task: z
    .object({ dueAt: z.string().nullable(), hasTime: z.boolean().describe('false: any time of that day'), completedAt: z.string().nullable(), repeat: z.object({ days: z.array(z.enum(mondayFirst)), until: z.string() }).optional().describe('A series: it is done again on those days until that one. `dueAt` is the next') })
    .nullable()
    .describe('null: it is not something to do'),
  mentionedDate: z.string().nullable().describe('The date that the words mention, if it is not something to do'),
  createdAt: z.string(),
  author: z.string().nullable().describe('"you": who asks. Otherwise their name in the space, or null without one'),
})

/** The names that people chose in the space. Never their emails. */
export type AuthorOf = (memory: Pick<Memory, 'userId'>) => string | null

export async function authorsIn(members: Pick<Members, 'see'>, { userId, spaceId, space }: Entered): Promise<AuthorOf> {
  const people = space.kind === 'personal' ? [] : (await members.see(userId, spaceId)).members
  const names = new Map(people.map((member) => [member.userId, member.name]))
  return (memory) => (memory.userId === userId ? 'you' : (names.get(memory.userId) ?? null))
}

const iso = (date: Date | null | undefined) => date?.toISOString() ?? null

export function reference(memory: Memory, authorOf: AuthorOf, length = EXCERPT): z.input<typeof referenceOutput> {
  const { id, text, person, place, item, task, mentionedDate, createdAt } = memory
  return {
    memoryId: id, ...excerptOf(text, length), person, place, item,
    task: task && { dueAt: iso(task.dueAt), hasTime: task.hasTime, completedAt: iso(task.completedAt), ...(task.repeat && { repeat: { days: task.repeat.days, until: task.repeat.until } }) },
    mentionedDate: iso(mentionedDate?.at), createdAt: createdAt.toISOString(), author: authorOf(memory),
  }
}

/** Up to a whole word, and never half a character. */
export function excerptOf(text: string, length: number): { text: string; isExcerpt: boolean } {
  if (text.length <= length) return { text, isExcerpt: false }
  const cut = text.slice(0, length + 1)
  const space = cut.search(/\s\S*$/)
  return { text: `${(space > length / 2 ? cut.slice(0, space) : cut.slice(0, length)).replace(/[\ud800-\udbff]$/, '').trimEnd()}…`, isExcerpt: true }
}
