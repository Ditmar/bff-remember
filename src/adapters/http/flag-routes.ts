import type { FastifyPluginAsync } from 'fastify'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import type { Services } from './server.ts'

export function flagRoutes({ flags }: Services): FastifyPluginAsync {
  return async (root) => {
    root.withTypeProvider<ZodTypeProvider>().get(
      '/flags',
      {
        schema: {
          tags: ['flags'],
          summary: 'Which features are on. The app needs them before anyone signs in, so they are public',
          response: { 200: z.object({ flags: z.record(z.string(), z.boolean()) }) },
        },
      },
      async () => ({ flags: await flags.forApp() }),
    )
  }
}
