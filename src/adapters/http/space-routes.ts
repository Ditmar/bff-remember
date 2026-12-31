import type { FastifyPluginAsync } from 'fastify'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { identityOf, requireIdentity } from './identity.ts'
import { errorOutput, spaceOutput } from './schemas.ts'
import type { Services } from './server.ts'

export function spaceRoutes({ spaces, identity }: Services): FastifyPluginAsync {
  return async (root) => {
    requireIdentity(root, identity)
    const app = root.withTypeProvider<ZodTypeProvider>()

    app.get(
      '/spaces',
      {
        schema: {
          tags: ['spaces'],
          security: [{ token: [] }],
          summary: 'The spaces of the person: the personal one first',
          response: { 200: z.object({ items: z.array(spaceOutput) }), '4xx': errorOutput },
        },
      },
      async (req) => ({ items: await spaces.list(identityOf(req).id) }),
    )
  }
}
