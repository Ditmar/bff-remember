import type { FastifyPluginAsync, FastifyRequest } from 'fastify'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { AppError } from '../../domain/errors.ts'
import { sayableKinds } from '../../domain/fact.ts'
import type { Memory } from '../../domain/memory.ts'
import { MAX_PHOTO_BYTES, MAX_PHOTOS } from '../../domain/photo.ts'
import { isTimeZone } from '../../domain/zones.ts'
import { identityOf, requireIdentity } from './identity.ts'
import {
  audience, date, errorOutput, factValue, listQuery, memoryChanges, memoryOutput, newMemory, photoOutput, repeatRule, present, presentPhoto, savedMemoryOutput,
  searchFilter, spaceId, suggestionsOutput, text as noteText, words,
} from './schemas.ts'
import type { Services } from './server.ts'

const base = { tags: ['memories'], security: [{ token: [] }] }
const params = z.object({ id: z.uuid().toLowerCase() })
const contextOutput = z.object({
  context: z
    .object({
      person: z.string().nullable(),
      place: z.string().nullable(),
      item: z.string().nullable(),
      task: z.object({ dueAt: z.string().nullable(), hasTime: z.boolean(), repeat: repeatRule.extend({ timeZone: z.string() }).optional().describe('Only of a series') }).nullable().describe('null: it is nothing to do'),
      mentionedDate: z.object({ at: z.string(), hasTime: z.boolean() }).nullable().describe('The day it is about, if it is not the one of `task`'),
    })
    .nullable()
    .describe('null: it could not be read, and has to be saved as it is'),
})
const oneMemory = { 200: memoryOutput, '4xx': errorOutput }
const itemParams = z.object({ id: z.uuid().toLowerCase(), itemId: z.uuid().toLowerCase() })
const factParams = z.object({ id: z.uuid().toLowerCase(), factId: z.uuid().toLowerCase() })
const photoParams = z.object({ id: z.uuid().toLowerCase(), photoId: z.uuid().toLowerCase() })

export function memoryRoutes({ clock, contextReader, documents, facts, memories, search, identity, photos, spaces, suggester }: Services): FastifyPluginAsync {
  const show = (memory: Memory, req: FastifyRequest) => present(memory, identityOf(req).id, photos.urlOf, documents.urlOf, clock())
  return async (root) => {
    requireIdentity(root, identity)
    // Photos arrive as they are, not inside JSON.
    root.addContentTypeParser(/^image\//, { parseAs: 'buffer', bodyLimit: MAX_PHOTO_BYTES }, (_req, body, done) =>
      done(null, body),
    )
    const app = root.withTypeProvider<ZodTypeProvider>()

    app.get(
      '/memories',
      {
        schema: {
          ...base,
          summary:
            'List memories: newest first, or by date when asking for pending ones or for dates. The filters can be combined',
          querystring: listQuery,
          response: {
            200: z.object({
              items: z.array(memoryOutput),
              next: z.string().nullable().describe('Cursor of the next page'),
              total: z.number(),
            }),
            '4xx': errorOutput,
          },
        },
      },
      async (req) => {
        const { spaceId, ...filter } = req.query
        const page = await memories.list(await spaces.enter(identityOf(req).id, spaceId), filter)
        return { ...page, items: await Promise.all(page.items.map((memory) => show(memory, req))) }
      },
    )

    app.post(
      '/memories',
      {
        schema: {
          ...base,
          summary: 'Save a memory',
          body: newMemory,
          response: { 200: savedMemoryOutput, 201: savedMemoryOutput, '4xx': errorOutput },
        },
      },
      async (req, res) => {
        const { id, region, spaceId, ...input } = req.body
        const { memory, isNew } = await memories.create(await spaces.enter(identityOf(req).id, spaceId), input, id)
        const proposed = await suggester.propose(memory, input.text, region)
        // With another shape the answer would be a 500, and the memory is already saved.
        const checked = proposed && suggestionsOutput.safeParse(proposed)
        if (checked?.error) req.log.error({ error: checked.error.name }, 'Could not send the suggestions for a note')
        const saved = await show(memory, req)
        return res.status(isNew ? 201 : 200).send(checked?.success ? { ...saved, suggestions: checked.data } : saved)
      },
    )

    app.post(
      '/memories/context',
      {
        config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
        schema: {
          ...base,
          summary: 'What a text says of itself, read by an AI before it is saved. It stores nothing: send what is useful with `POST /memories`',
          body: z.strictObject({
            text: noteText,
            timeZone: z.string().max(60).refine(isTimeZone, 'Use a time zone such as America/La_Paz.'),
            writtenAt: date.optional().describe('When the words were written, that says which day "tomorrow" is. Without it, now'),
          }),
          response: { 200: contextOutput, '4xx': errorOutput },
        },
      },
      async (req) => {
        const context = await contextReader.read(identityOf(req).id, req.body)
        const { task, mentionedDate } = context ?? {}
        return {
          context: context && {
            ...context,
            task: task ? { ...task, dueAt: task.dueAt?.toISOString() ?? null } : null,
            mentionedDate: mentionedDate ? { ...mentionedDate, at: mentionedDate.at.toISOString() } : null,
          },
        }
      },
    )

    app.get('/memories/:id', { schema: { ...base, params, response: oneMemory } }, async (req) =>
      show(await memories.get(identityOf(req).id, req.params.id), req),
    )

    app.patch(
      '/memories/:id',
      { schema: { ...base, params, body: memoryChanges, response: oneMemory } },
      async (req) => {
        const { updatedAt, ...changes } = req.body
        return show(await memories.edit(identityOf(req).id, req.params.id, changes, updatedAt), req)
      },
    )

    app.delete('/memories/:id', { schema: { ...base, params } }, async (req, res) => {
      await memories.delete(identityOf(req).id, req.params.id)
      return res.status(204).send()
    })

    app.post(
      '/memories/:id/move',
      {
        schema: {
          ...base,
          summary: 'Take it to another space, with its photos and all it has. Only who wrote it can, and those who saw it in the other one no longer do',
          params,
          body: z.strictObject({ spaceId, audience, updatedAt: date.describe('As last received') }),
          response: oneMemory,
        },
      },
      async (req) => {
        const { id: userId } = identityOf(req)
        const to = await spaces.enter(userId, req.body.spaceId)
        return show(await memories.move(userId, req.params.id, to, req.body.audience, req.body.updatedAt), req)
      },
    )

    app.post(
      '/memories/:id/facts',
      {
        schema: {
          ...base,
          summary: 'Say something of it by hand, such as when it was bought. It is certain, and takes the place of what was said before',
          params,
          body: z.strictObject({
            kind: z.enum(sayableKinds),
            value: factValue.describe('Days as 2026-12-30, `warranty_months` as 24, `total` as 1250.00 BOB'),
          }),
          response: oneMemory,
        },
      },
      async (req) => show(await facts.say(identityOf(req).id, req.params.id, req.body.kind, req.body.value), req),
    )

    for (const [action, completed] of [['complete', true], ['reopen', false]] as const) {
      app.post(
        `/memories/:id/${action}`,
        {
          schema: {
            ...base,
            summary: completed ? 'Say that it is done. In a series, only the next one' : 'Say that it is still to be done. In a series, the last one that was done',
            params,
            body: z.strictObject({ dueAt: date.optional().describe('In a series, the date of the one that is done: so sending it again never does two') }).nullish(),
            response: oneMemory,
          },
        },
        async (req) => show(await memories.setCompleted(identityOf(req).id, req.params.id, completed, req.body?.dueAt), req),
      )
      app.post(
        `/memories/:id/checklist/:itemId/${action}`,
        {
          schema: {
            ...base,
            summary: `${completed ? 'Check off' : 'Reopen'} one item of the list. It can be repeated, and the to-do itself does not change`,
            params: itemParams,
            response: oneMemory,
          },
        },
        async (req) =>
          show(await memories.setItemCompleted(identityOf(req).id, req.params.id, req.params.itemId, completed), req),
      )
    }

    app.post(
      '/memories/:id/facts/:factId/confirm',
      {
        schema: {
          ...base,
          summary: 'Say that something read in the memory is right, or put it right: with `value` or, in a loan, with `thing` and `person`. The words of the memory do not change',
          params: factParams,
          body: z.strictObject({ value: factValue.optional(), thing: factValue.optional(), person: factValue.optional() }).nullish(),
          response: oneMemory,
        },
      },
      async (req) => show(await facts.confirm(identityOf(req).id, req.params.id, req.params.factId, req.body ?? {}), req),
    )

    app.post(
      '/memories/:id/facts/:factId/reject',
      { schema: { ...base, summary: 'Say that it is wrong. It is not proposed again', params: factParams, response: oneMemory } },
      async (req) => show(await facts.reject(identityOf(req).id, req.params.id, req.params.factId), req),
    )

    app.put(
      '/memories/:id/photos/:photoId',
      {
        bodyLimit: MAX_PHOTO_BYTES,
        config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
        schema: {
          ...base,
          summary: `Add a photo, up to ${MAX_PHOTOS} per memory. The body is the image itself (JPEG, PNG or WebP, at most ${MAX_PHOTO_BYTES / 1024 / 1024} MB) with its Content-Type. The id is made by the app, so retrying never adds it twice`,
          params: photoParams,
          response: { 200: photoOutput, 201: photoOutput, '4xx': errorOutput },
        },
      },
      async (req, res) => {
        if (!Buffer.isBuffer(req.body)) throw new AppError('invalid_photo', 'Use a photo in JPEG, PNG or WebP.')
        const { id, photoId } = req.params
        const { photo, isNew } = await photos.add(identityOf(req).id, id, photoId, req.body)
        const shown = await presentPhoto(photo, photos.urlOf)
        return res.status(isNew ? 201 : 200).send(shown!)
      },
    )

    app.delete(
      '/memories/:id/photos/:photoId',
      { schema: { ...base, summary: 'Remove a photo', params: photoParams } },
      async (req, res) => {
        await photos.remove(identityOf(req).id, req.params.id, req.params.photoId)
        return res.status(204).send()
      },
    )

    app.post(
      '/search',
      {
        config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
        schema: {
          ...base,
          summary: 'Find memories by asking. Returns the original words, never a generated answer',
          body: z.strictObject({
            spaceId,
            query: words.min(1, 'Write what you want to find.').max(500),
            limit: z.number().int().min(1).max(50).default(10),
            filter: searchFilter,
          }),
          response: {
            200: z.object({
              mode: z.enum(['meaning', 'keywords']),
              results: z.array(
                z.object({
                  memory: memoryOutput,
                  highlights: z.array(z.object({ start: z.number(), end: z.number() })),
                }),
              ),
            }),
            '4xx': errorOutput,
          },
        },
      },
      async (req) => {
        const { mode, results } = await search.find(await spaces.enter(identityOf(req).id, req.body.spaceId), req.body.query, req.body.limit, req.body.filter)
        const shown = await Promise.all(results.map(async (r) => ({ memory: await show(r.memory, req), highlights: r.highlights })))
        return { mode, results: shown }
      },
    )
  }
}
