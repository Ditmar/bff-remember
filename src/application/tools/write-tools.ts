import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { type Content, contentOf, type Proposal } from '../../domain/action.ts'
import { AppError } from '../../domain/errors.ts'
import { createMemory, editMemory, MAX_CHECKLIST_ITEM_LENGTH, MAX_CHECKLIST_ITEMS, type Memory, type MemoryChanges, type MemoryInput } from '../../domain/memory.ts'
import { canWrite, EVERYONE } from '../../domain/permissions.ts'
import { mondayFirst } from '../../domain/repeat.ts'
import { isTimeZone } from '../../domain/zones.ts'
import type { Memories } from '../memories.ts'
import type { Clock } from '../ports.ts'
import type { Entered } from '../spaces.ts'
import { uuid } from './reference.ts'
import type { WriteTool } from './tool.ts'

const words = (max: number) => z.string().trim().min(1).max(max)
const text = words(4_000)
const detail = words(120)
const language = z.enum(['es', 'en']).optional().describe('The language of the text')
const due = z
  .strictObject({
    at: z.iso
      .datetime({ offset: true })
      .refine((at) => !at.endsWith('Z'), 'Use the time of the person with its offset, such as 2027-01-06T09:00:00-04:00.')
      .describe('The time of the person with its offset, such as 2027-01-06T09:00:00-04:00'),
    hasTime: z.boolean().describe('false: they said a day and no time. Any time of that day will do in `at`'),
  })
    .transform(({ at, hasTime }) => ({ dueAt: hasTime ? new Date(at) : endOfDay(at), hasTime, offset: offsetOf(at) }))
const repeat = z
  .strictObject({
    days: z.array(z.enum(mondayFirst)).min(1).max(7).describe('"From Monday to Friday" are five, and "every day" seven'),
    lasts: z.strictObject({ count: z.int().min(1).max(1_000), unit: z.enum(['day', 'week', 'month']) }).optional().describe('Only if they say for how long, such as "for 3 months". A year is 12 months'),
    until: z.iso.date().optional().describe('Only if they say its last day'),
    timeZone: z.string().max(60).refine(isTimeZone, 'Use a time zone such as America/La_Paz.').optional().describe('Of the person, such as America/La_Paz, if you know it'),
  })
  .describe('To do it again on some days of the week, at the time of `due`: one reminder is the whole series. Without `lasts` nor `until` it lasts three months: say until which day, that is in the answer. It can\'t be by month or by year')
const dueOrNone = due.nullable().optional()
type RepeatAsked = z.output<typeof repeat>
const visibility = z
  .enum(['private', 'space'])
  .default('space')
  .describe('`private`: only for them, also in a household or a company. `space`: everyone there will see it, so they are asked first')
const details = {
  person: detail.optional().describe('Who it is about'),
  place: detail.optional().describe('Where'),
  item: detail.optional().describe('The thing that it is about'),
}
const ASKED = 'It answers `needs_confirmation` when the person has to say yes: tell them what is going to change and that they have to accept it in Recuerda. You cannot do it for them, and nothing is saved until then.'

/** The last millisecond of that day, where the offset is from. */
function endOfDay(at: string): Date {
  return new Date(`${at.slice(0, 10)}T23:59:59.999${offsetOf(at)}`)
}

const offsetOf = (at: string) => /[+-]\d\d:\d\d$/.exec(at)![0]

/** The tools that write. None deletes, moves, shares what was private or writes to a customer. */
export function writeTools(memories: Pick<Memories, 'checkRepeat' | 'create' | 'edit' | 'getTo' | 'setCompleted'>, clock: Clock): WriteTool[] {
  /** The two that make a memory. */
  function making<Input extends z.ZodType>(definition: Pick<WriteTool, 'name' | 'title' | 'description'> & { input: Input }, inputOf: (input: z.output<Input>) => MemoryInput): WriteTool {
    const withAudience = ({ space }: Entered, input: z.output<Input>): MemoryInput => {
      const isPrivate = (input as { visibility: string }).visibility === 'private' && space.kind !== 'personal'
      return { ...inputOf(input), ...(isPrivate && { audience: { ...EVERYONE, visibility: 'private' as const } }) }
    }
    return writeTool({
      ...definition, replaces: false,
      async prepare(place, input) {
        if (!canWrite(place.space)) throw new AppError('forbidden', 'You can only read in this space.')
        const made = withAudience(place, input)
        await memories.checkRepeat(made.task)
        const memory = createMemory(randomUUID(), place, made, clock())
        const isShared = place.space.kind !== 'personal' && memory.audience.visibility !== 'private'
        return { version: null, ask: isShared ? { why: ['shared'], before: null, after: contentOf(memory) } : null }
      },
      // The id of the action: trying again finds what the first one saved.
      write: async (place, input, { id }) => (await memories.create(place, withAudience(place, input), id)).memory.id,
    })
  }

  /** Of the space of the session. */
  async function open(place: Entered, id: string, completes: boolean): Promise<Memory> {
    const { memory } = await memories.getTo(completes ? 'complete' : 'edit', place.userId, id)
    if (memory.spaceId !== place.spaceId) throw new AppError('not_found', "We couldn't find that memory.")
    return memory
  }

  return [
    making({
      name: 'save_memory',
      title: 'Save a memory',
      description: `Saves something that the person wants to remember, in their own words: don't rewrite them nor add what they didn't say. Use \`create_reminder\` if it is something to do on a date. ${ASKED}`,
      input: z.strictObject({
        text: text.describe('The words of the person'), ...details,
        checklist: z.array(words(MAX_CHECKLIST_ITEM_LENGTH)).max(MAX_CHECKLIST_ITEMS).optional().describe('Only if they gave a list, such as things to buy'),
        visibility, language,
      }),
    }, ({ checklist, visibility: _, ...input }) => ({ ...input, checklist: checklist?.map((text) => ({ id: randomUUID(), text, completed: false })) })),

    making({
      name: 'create_reminder',
      title: 'Create a reminder',
      description: `Saves something to do on a date, and the phone of the person warns them. If they didn't say the day, or it can be understood in two ways, ask before using it. ${ASKED}`,
      input: z.strictObject({ text: text.describe('What they have to do, in their words'), due: due.describe('With `repeat`, its first day and its time'), repeat: repeat.optional(), ...details, visibility, language }),
    }, ({ due: { offset, ...due }, repeat, visibility: _, ...input }) => ({ ...input, task: { ...due, ...(repeat && { repeat: { ...repeat, timeZone: repeat.timeZone ?? offset } }) } })),

    writeTool({
      name: 'update_memory',
      title: 'Change a memory',
      description: `Changes a memory that exists: mark it as done with \`completed\`, or put right its words, its details or its date. Send only what changes. Anything but \`completed\` replaces what was there. ${ASKED}`,
      replaces: true,
      input: z
        .strictObject({
          memoryId: uuid,
          completed: z.boolean().optional().describe('Of something to do. It goes alone. In a series, only the next one: it goes on to the one after it'),
          text: text.optional().describe('All the text, with the change'),
          person: detail.nullable().optional(), place: detail.nullable().optional(), item: detail.nullable().optional(),
          due: due.nullable().optional().describe('null: it no longer has a date. In a series, its next one, and the time of the rest'),
          repeat: repeat.nullable().optional().describe('All of the series, with the change. null: it no longer repeats'),
        })
        .refine((input) => Object.keys(input).length > 1, 'Say what changes.')
        .refine(({ completed, ...input }) => completed === undefined || Object.keys(input).length === 1, { path: ['completed'], message: 'It goes alone.' }),
      async prepare(place, { memoryId, completed, ...input }) {
        const memory = await open(place, memoryId, completed !== undefined)
        // It can be undone with a touch.
        if (completed !== undefined) {
          if (!memory.task) throw new AppError('not_a_task', "This memory isn't marked as a to-do.")
          return { version: memory.updatedAt, ask: null }
        }
        const changes = changesOf(input, memory)
        await memories.checkRepeat(changes.task, memory)
        const edited = editMemory(memory, changes, clock())
        const ask: Proposal = { why: ['replaces'], before: contentOf(memory), after: contentOf(edited) }
        if (same(ask.before!, ask.after)) throw new AppError('invalid_input', 'It already says that.')
        if (place.space.kind !== 'personal' && memory.audience.visibility !== 'private') ask.why.unshift('shared')
        return { version: memory.updatedAt, ask }
      },
      async write(place, { memoryId, completed, ...input }, { version }) {
        const memory = await open(place, memoryId, completed !== undefined)
        if (completed !== undefined) {
          // In a series, another try that could not say so already went on to the next one.
          const isPending = memory.task?.repeat ? memory.updatedAt.getTime() === version?.getTime() : (memory.task?.completedAt != null) !== completed
          if (isPending) await memories.setCompleted(place.userId, memoryId, completed)
          return memoryId
        }
        const changes = changesOf(input, memory)
        // Another try did it and could not say so. Changed by anyone else, `edit` refuses.
        const isDone = memory.updatedAt.getTime() !== version!.getTime() && same(contentOf(memory), contentOf(editMemory(memory, changes, memory.createdAt)))
        if (!isDone) await memories.edit(place.userId, memoryId, changes, version!)
        return memoryId
      },
    }),
  ]
}

/** Without a date it is still something to do, if it was. */
function changesOf({ due, repeat, ...changes }: { due?: z.output<typeof dueOrNone>; repeat?: RepeatAsked | null | undefined } & Omit<MemoryChanges, 'task'>, { task }: Memory): MemoryChanges {
  if (due === undefined && repeat === undefined) return changes
  if (due === null) return { ...changes, task: task && { dueAt: null, hasTime: false } }
  const { offset, ...date } = due ?? { dueAt: task?.dueAt ?? null, hasTime: task?.hasTime ?? false }
  const timeZone = repeat?.timeZone ?? task?.repeat?.timeZone ?? offset
  if (repeat && !timeZone) throw new AppError('invalid_input', 'Send also `due`, with its first day and its time.')
  return { ...changes, task: { ...date, ...(repeat !== undefined && { repeat: repeat && { ...repeat, timeZone: timeZone! } }) } }
}
const same = (a: Content, b: Content) => JSON.stringify(a) === JSON.stringify(b)

/** Keeps the types of the schema. */
const writeTool = <Input extends z.ZodType>(definition: Omit<WriteTool<Input>, 'access'>): WriteTool =>
  ({ ...definition, access: 'write' }) as unknown as WriteTool
