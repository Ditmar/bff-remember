import { z } from 'zod'
import type { Memory } from '../../domain/memory.ts'
import type { Photo } from '../../domain/photo.ts'

export const email = z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email.'))

const date = z.iso
  .datetime({ offset: true, error: 'Use a date with a time zone, like 2026-11-12T14:30:00-04:00.' })
  .transform((v) => new Date(v))
  .refine((d) => d.getUTCFullYear() < 3000, 'Choose an earlier date.')
// Postgres can't store the NUL character.
export const words = z.string().overwrite((v) => v.replaceAll('\0', '').trim())
const detail = words
  .max(120)
  .nullable()
  .transform((v) => v || null)
const text = words.min(1, 'Write what you want to remember.').max(4000)
const detailFilter = words.min(1).max(120).optional()

export const listQuery = z
  .object({
    status: z.enum(['all', 'pending']).default('all').describe('`pending`: only the to-dos not done yet'),
    limit: z.coerce.number().int().min(1).max(100).default(30),
    cursor: z.string().max(200).optional(),
    dueFrom: date.optional().describe('To-dos whose date is at this instant or later, done or not'),
    dueTo: date.optional().describe('…and before this one. For a day, its start and the start of the next one'),
    person: detailFilter.describe('Memories with this person, without minding capitals'),
    place: detailFilter.describe('…with this place'),
    item: detailFilter.describe('…with this item'),
  })
  .refine((q) => !q.dueFrom || !q.dueTo || q.dueFrom < q.dueTo, {
    path: ['dueTo'],
    message: 'It has to be after dueFrom.',
  })
const task = z.strictObject({ dueAt: date.nullable() }).nullable()
const language = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z]{2,3}$/, 'Use a language code, like es or en.')
  .describe('Language of the text, such as es or en. Keyword search reads the memory in it')

export const newMemory = z.strictObject({
  id: z.uuid().toLowerCase().optional().describe('UUID made by the app; makes retries safe'),
  text,
  person: detail.optional(),
  place: detail.optional(),
  item: detail.optional(),
  task: task.optional(),
  language: language.optional(),
})

export const memoryChanges = z
  .strictObject({
    text: text.optional(),
    person: detail.optional(),
    place: detail.optional(),
    item: detail.optional(),
    task: task.optional(),
    language: language.optional(),
    updatedAt: date.describe('As last received. If the memory has changed since then, the answer is 409'),
  })
  .refine((c) => Object.keys(c).length > 1, 'Send at least one change.')

export const photoOutput = z.object({
  id: z.string(),
  url: z.string().describe('Works without the token for one to two hours. It stays the same during each hour'),
})

export const memoryOutput = z.object({
  id: z.string(),
  text: z.string(),
  person: z.string().nullable(),
  place: z.string().nullable(),
  item: z.string().nullable(),
  task: z.object({ dueAt: z.string().nullable(), completedAt: z.string().nullable() }).nullable(),
  language: z.string().nullable().describe("null if it was saved without one: the server's default is used"),
  photos: z.array(photoOutput).describe('The oldest first'),
  indexed: z.boolean().describe('false while it cannot be found by meaning yet'),
  createdAt: z.string(),
  updatedAt: z.string(),
})

export const sessionOutput = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  expiresIn: z.number().describe('Lifetime of the access token, in seconds'),
  user: z.object({ id: z.string(), email: z.string() }),
})

export const errorOutput = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    fields: z.record(z.string(), z.string()).optional(),
  }),
})

export type PhotoUrl = (photo: Photo) => Promise<string | null>

export async function presentPhoto(photo: Photo, urlOf: PhotoUrl): Promise<z.infer<typeof photoOutput> | null> {
  const url = await urlOf(photo)
  return url === null ? null : { id: photo.id, url }
}

export async function present(m: Memory, urlOf: PhotoUrl): Promise<z.infer<typeof memoryOutput>> {
  const photos = await Promise.all(m.photos.map((photo) => presentPhoto(photo, urlOf)))
  return {
    id: m.id,
    text: m.text,
    person: m.person,
    place: m.place,
    item: m.item,
    task: m.task && {
      dueAt: m.task.dueAt?.toISOString() ?? null,
      completedAt: m.task.completedAt?.toISOString() ?? null,
    },
    language: m.language,
    photos: photos.filter((photo) => photo !== null),
    indexed: m.indexed,
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.updatedAt.toISOString(),
  }
}
