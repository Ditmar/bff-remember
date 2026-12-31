import { z } from 'zod'
import { type Document, isAudio, type Reading } from '../../domain/document.ts'
import { contradictions, knownFacts } from '../../domain/fact.ts'
import { loanEvents } from '../../domain/loans.ts'
import { MAX_CHECKLIST_ITEM_LENGTH, MAX_CHECKLIST_ITEMS, type Memory, type Task } from '../../domain/memory.ts'
import type { Photo } from '../../domain/photo.ts'
import { mondayFirst, occurrences, type Repeat } from '../../domain/repeat.ts'
import { personalSpaceOf, type Role, type SpaceKind } from '../../domain/space.ts'
import { warrantyOf } from '../../domain/warranty.ts'
import { isTimeZone } from '../../domain/zones.ts'

export const email = z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email.'))

export const date = z.iso
  .datetime({ offset: true, error: 'Use a date with a time zone, like 2026-11-12T14:30:00-04:00.' })
  .transform((v) => new Date(v))
  .refine((d) => d.getUTCFullYear() < 3000, 'Choose an earlier date.')
// Postgres can't store the NUL character.
export const words = z.string().overwrite((v) => v.replaceAll('\0', '').trim())
const detail = words
  .max(120)
  .nullable()
  .transform((v) => v || null)
export const text = words.min(1, 'Write what you want to remember.').max(4000)
const detailFilter = words.min(1).max(120).optional()

export const spaceId = z.uuid().toLowerCase().optional().describe('One of `GET /spaces`. Without it, the personal one')

export const listQuery = z
  .object({
    spaceId,
    status: z.enum(['all', 'pending']).default('all').describe('`pending`: only the to-dos not done yet'),
    limit: z.coerce.number().int().min(1).max(100).default(30),
    cursor: z.string().max(200).optional(),
    dueFrom: date.optional().describe('To-dos whose date is at this instant or later, done or not'),
    dueTo: date.optional().describe('…and before this one. For a day, its start and the start of the next one'),
    dateFrom: date
      .optional()
      .describe('Any memory whose date is at this instant or later: the one of its to-do or, without it, its `mentionedDate`'),
    dateTo: date.optional().describe('…and before this one'),
    person: detailFilter.describe('Memories with this person, without minding capitals'),
    place: detailFilter.describe('…with this place'),
    item: detailFilter.describe('…with this item'),
    customerId: z.uuid().toLowerCase().optional().describe('…about this customer'),
  })
  .refine((q) => !q.dueFrom || !q.dueTo || q.dueFrom < q.dueTo, {
    path: ['dueTo'],
    message: 'It has to be after dueFrom.',
  })
  .refine((q) => !q.dateFrom || !q.dateTo || q.dateFrom < q.dateTo, {
    path: ['dateTo'],
    message: 'It has to be after dateFrom.',
  })

const inOrder = (q: { dateFrom?: Date | undefined; dateTo?: Date | undefined }) => !q.dateFrom || !q.dateTo || q.dateFrom < q.dateTo

export const searchFilter = z
  .strictObject({
    status: z.enum(['all', 'pending']).optional(),
    dateFrom: date.optional().describe('As in `GET /memories`'),
    dateTo: date.optional(),
    person: detailFilter,
    place: detailFilter,
    item: detailFilter,
  })
  .refine(inOrder, { path: ['dateTo'], message: 'It has to be after dateFrom.' })
  .optional()
  .describe('To look only among some memories')

export const factValue = words.min(1, 'Write the right value.').max(500)

const day = z.iso.date()
export const repeatRule = z.object({
  days: z.array(z.enum(mondayFirst)).describe('From Monday to Sunday'),
  until: z.string().describe('The last day that can have one, such as 2027-03-30'),
})
const repeat = z
  .strictObject({
    days: z.array(z.enum(mondayFirst)).min(1, 'Choose at least one day.').max(7),
    until: day.optional().describe('Its last day. Without it, three months'),
    timeZone: z.string().max(60).refine(isTimeZone, 'Use a time zone such as America/La_Paz.').describe('Where those days are'),
  })
  .nullable()
  .optional()
  .describe('A series: it is done again on those days, at the time of `dueAt`, that moves to the first of them. null: only once. Without it, an edit leaves it as it was')

const task = z
  .strictObject({
    dueAt: date.nullable(),
    hasTime: z
      .boolean()
      .optional()
      .describe(
        'false: only the day matters, and `dueAt` is its last millisecond on the phone. If it is missing, it has a time, unless an edit sends the same date again: then it stays as it was',
      ),
    repeat,
  })
  .nullable()
const checklist = z
  .array(
    z.strictObject({
      id: z.uuid().toLowerCase().describe('UUID made by the app. Unique within the memory'),
      text: words.min(1, 'Write something in this item.').max(MAX_CHECKLIST_ITEM_LENGTH),
      completed: z.boolean(),
    }),
  )
  .max(MAX_CHECKLIST_ITEMS, `A list can have up to ${MAX_CHECKLIST_ITEMS} items.`)
  .refine((items) => new Set(items.map(({ id }) => id)).size === items.length, 'Two items have the same id.')
const language = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z]{2,3}$/, 'Use a language code, like es or en.')
  .describe('Language of the text, such as es or en. Keyword search reads the memory in it')

/** It only helps to find the memory, so one that isn't valid is ignored instead of refusing the memory. */
const mentionedDate = z
  .strictObject({ at: date, hasTime: z.boolean() })
  .nullable()
  .optional()
  .catch(undefined)
  .describe(
    'The date that the words mention, such as "tomorrow", calculated on the phone. Without a time, `at` is the last millisecond of that day. It creates nothing to do and no reminder. If it is missing when the text changes, the memory is left without one',
  )

export const audience = z
  .strictObject({
    visibility: z.enum(['space', 'selected', 'private']),
    with: z.array(z.uuid().toLowerCase()).max(200).default([]).describe('Ids of members. Only with `selected`'),
    until: date.nullable().default(null).describe('From then on, only who wrote it sees it'),
  })
  .refine((a) => (a.visibility === 'selected') === a.with.length > 0, { path: ['with'], message: 'Choose who sees it.' })
  .refine((a) => a.visibility !== 'private' || !a.until, { path: ['until'], message: 'Nobody else sees it already.' })
  .optional()
  .describe('Who sees it in a household or an organization, besides who wrote it. Without it, everyone in the space')

const customer = z.uuid().toLowerCase().nullable().optional().describe('The customer it is about, in an organization')

/** Whatever it is, it never stops a note from being saved. */
const region = z
  .string()
  .optional()
  .catch(undefined)
  .describe('Region of the phone, such as BO, to read the phone numbers of the text. It is not stored. One that is not known is ignored')

export const newMemory = z.strictObject({
  id: z.uuid().toLowerCase().optional().describe('UUID made by the app; makes retries safe'),
  spaceId,
  text,
  person: detail.optional(),
  place: detail.optional(),
  item: detail.optional(),
  task: task.optional(),
  checklist: checklist.optional().describe('Things to check off, in order'),
  language: language.optional(),
  mentionedDate,
  audience,
  customerId: customer,
  region,
})

export const memoryChanges = z
  .strictObject({
    text: text.optional(),
    person: detail.optional(),
    place: detail.optional(),
    item: detail.optional(),
    task: task.optional(),
    checklist: checklist.optional().describe('The whole list, in order: an item that is missing is removed'),
    language: language.optional(),
    mentionedDate,
    audience,
    customerId: customer,
    updatedAt: date.describe('As last received. If the memory has changed since then, the answer is 409'),
  })
  .refine((c) => Object.keys(c).length > 1, 'Send at least one change.')

export const readingOutput = z
  .object({
    status: z.enum(['waiting', 'done', 'failed']),
    reason: z
      .enum(['illegible', 'damaged', 'protected', 'too_long', 'no_ai', 'failed'])
      .nullable()
      .describe('Why it could not be read. `illegible`: ask for a better photo. `failed`: it can be tried again'),
  })
  .optional()
  .describe('Whether what is written or said in it was read. Missing if it was not asked for')

export const documentOutput = z.object({
  id: z.string(),
  kind: z.enum(['document', 'audio']),
  contentType: z.string(),
  name: z.string().nullable(),
  size: z.number(),
  pages: z.number().nullable(),
  seconds: z.number().nullable(),
  url: z.string().describe('Works without the token for one to two hours'),
  reading: readingOutput,
})

export const photoOutput = z.object({
  id: z.string(),
  url: z.string().describe('Works without the token for one to two hours. It stays the same during each hour'),
  reading: readingOutput,
})

export const warrantyOutput = z.object({
  until: z.string().nullable().describe('The last day, as 2028-01-03. Calculated from the purchase if it is not written'),
  certain: z.boolean().describe('false: show it as a proposal'),
  missing: z.enum(['purchase_date']).nullable().describe('What has to be asked to know it'),
})

export const memoryOutput = z.object({
  id: z.string(),
  text: z.string(),
  person: z.string().nullable(),
  place: z.string().nullable(),
  item: z.string().nullable(),
  task: z
    .object({
      dueAt: z.string().nullable(),
      hasTime: z.boolean().describe('false: any time of that day, or no date'),
      completedAt: z.string().nullable(),
      repeat: repeatRule
        .extend({ timeZone: z.string(), upcoming: z.array(z.string()).describe('Its next dates, for the phone to warn about them. As `dueAt`') })
        .optional()
        .describe('Only of a series. `dueAt` is always the next one to be done, and completing it goes on to the one after it'),
    })
    .nullable(),
  language: z.string().nullable().describe("null if it was saved without one: the server's default is used"),
  photos: z.array(photoOutput).describe('The oldest first'),
  indexed: z.boolean().describe('false while it cannot be found by meaning yet'),
  createdAt: z.string(),
  updatedAt: z.string(),
  checklist: z
    .array(z.object({ id: z.string(), text: z.string(), completedAt: z.string().nullable() }))
    .describe('Things to check off, in order. Searching does not look at them'),
  mentionedDate: z
    .object({ at: z.string(), hasTime: z.boolean() })
    .nullable()
    .describe('The date that the words mention, only to find the memory. It is not a to-do'),
  facts: z
    .array(
      z.object({
        id: z.string(),
        kind: z.string().describe('Such as `purchase_date`. Others may be added'),
        value: z.string(),
        loan: z
          .object({ event: z.enum(loanEvents), thing: z.string(), person: z.string().nullable() })
          .optional()
          .describe('The parts of a `loan`'),
        status: z
          .enum(['extracted', 'inferred', 'confirmed'])
          .describe('`extracted`: it is written there. `inferred`: it follows from it. Only `confirmed` is certain: a person said so'),
        confidence: z.number().nullable().describe('From 0 to 1. null when nobody measured it'),
        source: z.object({
          type: z.enum(['text', 'photo', 'document', 'audio', 'person']).describe('`person`: someone said it, and no paper does'),
          id: z.string().nullable().describe('The one of the file. null for the words of the memory'),
          page: z.number().nullable(),
          quote: z.string().nullable().describe('The exact words that say it'),
        }),
      }),
    )
    .optional()
    .describe('What was read in it, with where. Missing if there is nothing'),
  documents: z.array(documentOutput).optional().describe('PDF and audio, the oldest first. Missing if there are none'),
  warranty: warrantyOutput
    .optional()
    .describe('Missing if nothing says that there is one, or if what is said clashes: see `conflicts`'),
  conflicts: z.array(z.string()).optional().describe('Kinds of `facts` with several values when only one can be right: ask, never choose'),
  customerId: z.string().optional(),
  shared: z
    .object({
      spaceId: z.string(),
      authorId: z.string(),
      visibility: z.enum(['space', 'selected', 'private']),
      with: z.array(z.string()).optional().describe('Only for who wrote it'),
      until: z.string().nullable(),
    })
    .optional()
    .describe('Only in a household or an organization'),
})

export const suggestionsOutput = z.object({
  intent: z.enum(['CREATE_CONTACT', 'CREATE_CHECKLIST', 'GENERAL_MEMORY']).nullable().describe('null when it is not clear'),
  score: z.number().min(0).max(1).nullable().describe('null: the rules do not measure how sure they are'),
  entities: z
    .array(
      z.object({ type: z.enum(['person', 'phone', 'item']), text: z.string(), start: z.int().min(0), end: z.int().min(1) }),
    )
    .describe('Exact words of the text, with their positions'),
  actions: z
    .array(
      z.discriminatedUnion('type', [
        z.object({
          id: z.uuid().describe('Always the same for the same memory'),
          type: z.literal('CREATE_CONTACT'),
          requiresConfirmation: z.literal(true),
          data: z.object({
            name: z.string(),
            phone: z.string().describe('The digits as they were written'),
            phoneE164: z.string().nullable().describe('null if the number is not valid for the region, or without one'),
          }),
        }),
        z.object({
          id: z.uuid().describe('Always the same for the same memory'),
          type: z.literal('CREATE_CHECKLIST'),
          requiresConfirmation: z.literal(true),
          data: z.object({
            items: z
              .array(z.object({ id: z.uuid().describe('To send back in `checklist`'), text: z.string().min(1).max(MAX_CHECKLIST_ITEM_LENGTH) }))
              .min(1)
              .max(MAX_CHECKLIST_ITEMS),
          }),
        }),
      ]),
    )
    .describe('What the app can offer. Other types may be added: ignore the ones you do not know'),
})

export const savedMemoryOutput = memoryOutput.extend({
  suggestions: suggestionsOutput
    .optional()
    .describe('Only while the `suggestions` flag is on. Missing if they could not be made, or if the text sent is not the saved one'),
})

export const sessionOutput = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  expiresIn: z.number().describe('Lifetime of the access token, in seconds'),
  user: z.object({ id: z.string(), email: z.string() }),
})

const kinds = ['personal', 'household', 'organization'] as const satisfies SpaceKind[]
export const roles = ['owner', 'admin', 'manager', 'supervisor', 'member', 'seller', 'viewer'] as const satisfies Role[]

export const spaceOutput = z.object({
  id: z.string(),
  kind: z.enum(kinds),
  name: z.string().nullable().describe('null for the personal one'),
  role: z.enum(roles).describe('What the person can do in it'),
})

export const memberOutput = z.object({
  userId: z.string(),
  email: z.string(),
  name: z.string().nullable().describe('What the others call them. null: show the email'),
  role: z.enum(roles),
  departmentId: z.string().nullable().describe('Only in an organization'),
  isYou: z.boolean(),
})

export const invitationOutput = z.object({ id: z.string(), email: z.string(), role: z.enum(roles), expiresAt: z.string() })

export const spaceDetailOutput = spaceOutput.extend({
  members: z.array(memberOutput).describe('The owners first, and the oldest'),
  invitations: z.array(invitationOutput).describe('Not accepted yet. Only for those who can invite'),
})

export const receivedInvitationOutput = z.object({
  id: z.string(),
  spaceId: z.string(),
  kind: z.enum(['household', 'organization']),
  spaceName: z.string(),
  role: z.enum(roles),
  invitedBy: z.string().nullable(),
  expiresAt: z.string(),
})

export const errorOutput = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    fields: z.record(z.string(), z.string()).optional(),
  }),
})

export type PhotoUrl = (photo: Photo) => Promise<string | null>

export type DocumentUrl = (document: Document) => Promise<string | null>

const presentReading = (readings: Reading[], id: string) => {
  const found = readings.find(({ fileId }) => fileId === id)
  return found && { reading: { status: found.status, reason: found.reason } }
}

export async function presentDocument(document: Document, urlOf: DocumentUrl, readings: Reading[] = []): Promise<z.infer<typeof documentOutput> | null> {
  const url = await urlOf(document)
  const { id, contentType, name, size, pages, seconds } = document
  return url === null ? null : { id, kind: isAudio(document) ? 'audio' : 'document', contentType, name, size, pages, seconds, url, ...presentReading(readings, id) }
}

export async function presentPhoto(photo: Photo, urlOf: PhotoUrl, readings: Reading[] = []): Promise<z.infer<typeof photoOutput> | null> {
  const url = await urlOf(photo)
  return url === null ? null : { id: photo.id, url, ...presentReading(readings, photo.id) }
}

function presentFacts({ facts }: Memory): Pick<z.infer<typeof memoryOutput>, 'facts' | 'conflicts'> {
  const known = knownFacts(facts)
  const conflicts = contradictions(known)
  return {
    ...(known.length && {
      facts: known.map(({ id, kind, value, data, status, confidence, source }) => ({ id, kind, value, ...(data && { loan: data }), status: status as 'confirmed', confidence, source })),
    }),
    ...(conflicts.length && { conflicts }),
  }
}

/** iOS keeps 64 alerts in all. The later ones come as the first ones pass. */
const MOST_UPCOMING = 30
const presentRepeat = ({ dueAt, hasTime, completedAt }: Task, repeat: Repeat, now: Date) => ({
  days: repeat.days, until: repeat.until, timeZone: repeat.timeZone,
  upcoming: dueAt && !completedAt ? occurrences({ dueAt, hasTime }, repeat, now, MOST_UPCOMING).map((at) => at.toISOString()) : [],
})

/** `userId`: who is going to see it. */
export async function present(m: Memory, userId: string, urlOf: PhotoUrl, documentUrl: DocumentUrl, now: Date): Promise<z.infer<typeof memoryOutput>> {
  const photos = await Promise.all(m.photos.map((photo) => presentPhoto(photo, urlOf, m.readings)))
  const documents = (await Promise.all(m.documents.map((one) => presentDocument(one, documentUrl, m.readings)))).filter((one) => one !== null)
  const warranty = warrantyOf(m.facts)
  return {
    id: m.id,
    text: m.text,
    person: m.person,
    place: m.place,
    item: m.item,
    task: m.task && {
      dueAt: m.task.dueAt?.toISOString() ?? null,
      hasTime: m.task.hasTime,
      completedAt: m.task.completedAt?.toISOString() ?? null,
      ...(m.task.repeat && { repeat: presentRepeat(m.task, m.task.repeat, now) }),
    },
    language: m.language,
    photos: photos.filter((photo) => photo !== null),
    indexed: m.indexed,
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.updatedAt.toISOString(),
    checklist: m.checklist.map(({ id, text, completedAt }) => ({ id, text, completedAt: completedAt?.toISOString() ?? null })),
    mentionedDate: m.mentionedDate && { at: m.mentionedDate.at.toISOString(), hasTime: m.mentionedDate.hasTime },
    ...(m.customerId && { customerId: m.customerId }),
    ...(documents.length && { documents }),
    ...presentFacts(m),
    ...(warranty && { warranty }),
    ...(m.spaceId !== personalSpaceOf(m.userId) && {
      shared: {
        spaceId: m.spaceId,
        authorId: m.userId,
        visibility: m.audience.visibility,
        ...(m.userId === userId && { with: m.audience.with }),
        until: m.audience.until?.toISOString() ?? null,
      },
    }),
  }
}
