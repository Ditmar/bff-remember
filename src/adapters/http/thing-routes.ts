import type { FastifyPluginAsync } from 'fastify'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { identityOf, requireIdentity } from './identity.ts'
import { errorOutput, memoryOutput, present, spaceId, warrantyOutput } from './schemas.ts'
import type { Services } from './server.ts'

export function thingRoutes({ clock, documents, identity, photos, spaces, things }: Services): FastifyPluginAsync {
  return async (root) => {
    requireIdentity(root, identity)
    const app = root.withTypeProvider<ZodTypeProvider>()

    app.get(
      '/things',
      {
        schema: {
          tags: ['things'],
          security: [{ token: [] }],
          summary: 'The things of the house with their invoices, manuals and warranties, worked out from the memories that the person can see',
          querystring: z.object({ spaceId }),
          response: {
            200: z.object({
              items: z.array(
                z.object({
                  name: z.string().nullable().describe('null: nobody said what it is. Show its memory'),
                  memories: z.array(memoryOutput).describe('All that tell something of it, the newest first'),
                  warranty: warrantyOutput.nullable().describe('From all of them together'),
                  conflicts: z.array(z.string()).describe('Kinds of `facts` with several values when only one can be right: ask, never choose'),
                }),
              ),
            }),
            '4xx': errorOutput,
          },
        },
      },
      async (req) => {
        const userId = identityOf(req).id
        const found = await things.list(await spaces.enter(userId, req.query.spaceId))
        const items = await Promise.all(
          found.map(async ({ name, memories, warranty, conflicts }) => ({
            name, warranty, conflicts,
            memories: await Promise.all(memories.map((memory) => present(memory, userId, photos.urlOf, documents.urlOf, clock()))),
          })),
        )
        return { items }
      },
    )
  }
}
