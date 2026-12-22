import type { FastifyPluginAsync } from 'fastify'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { identityOf, requireIdentity } from './identity.ts'
import { errorOutput, memoryChanges, memoryOutput, newMemory, present, words } from './schemas.ts'
import type { Services } from './server.ts'

const base = { tags: ['memories'], security: [{ token: [] }] }
const params = z.object({ id: z.uuid().toLowerCase() })
const oneMemory = { 200: memoryOutput, '4xx': errorOutput }

export function memoryRoutes({ memories, search, identity }: Services): FastifyPluginAsync {
  return async (root) => {
    requireIdentity(root, identity)
    const app = root.withTypeProvider<ZodTypeProvider>()

    app.get(
      '/memories',
      {
        schema: {
          ...base,
          summary: 'List memories: newest first, or pending to-dos by date',
          querystring: z.object({
            status: z.enum(['all', 'pending']).default('all'),
            limit: z.coerce.number().int().min(1).max(100).default(30),
            cursor: z.string().max(200).optional(),
          }),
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
        const page = await memories.list(identityOf(req).id, req.query)
        return { ...page, items: page.items.map(present) }
      },
    )

    app.post(
      '/memories',
      {
        schema: {
          ...base,
          summary: 'Save a memory',
          body: newMemory,
          response: { 201: memoryOutput, ...oneMemory },
        },
      },
      async (req, res) => {
        const { id, ...input } = req.body
        const { memory, isNew } = await memories.create(identityOf(req).id, input, id)
        return res.status(isNew ? 201 : 200).send(present(memory))
      },
    )

    app.get('/memories/:id', { schema: { ...base, params, response: oneMemory } }, async (req) =>
      present(await memories.get(identityOf(req).id, req.params.id)),
    )

    app.patch(
      '/memories/:id',
      { schema: { ...base, params, body: memoryChanges, response: oneMemory } },
      async (req) => {
        const { updatedAt, ...changes } = req.body
        return present(await memories.edit(identityOf(req).id, req.params.id, changes, updatedAt))
      },
    )

    app.delete('/memories/:id', { schema: { ...base, params } }, async (req, res) => {
      await memories.delete(identityOf(req).id, req.params.id)
      return res.status(204).send()
    })

    for (const [action, completed] of [['complete', true], ['reopen', false]] as const) {
      app.post(`/memories/:id/${action}`, { schema: { ...base, params, response: oneMemory } }, async (req) =>
        present(await memories.setCompleted(identityOf(req).id, req.params.id, completed)),
      )
    }

    app.post(
      '/search',
      {
        config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
        schema: {
          ...base,
          summary: 'Find memories by asking. Returns the original words, never a generated answer',
          body: z.strictObject({
            query: words.min(1, 'Write what you want to find.').max(500),
            limit: z.number().int().min(1).max(50).default(10),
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
        const { mode, results } = await search.find(identityOf(req).id, req.body.query, req.body.limit)
        return { mode, results: results.map((r) => ({ memory: present(r.memory), highlights: r.highlights })) }
      },
    )
  }
}
