import type { FastifyPluginAsync } from 'fastify'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { isTimeZone } from '../../domain/zones.ts'
import { identityOf, requireIdentity } from './identity.ts'
import type { Services } from './server.ts'

const base = { tags: ['devices'], security: [{ token: [] }] }

export function deviceRoutes({ devices, identity }: Services): FastifyPluginAsync {
  return async (root) => {
    requireIdentity(root, identity)
    const app = root.withTypeProvider<ZodTypeProvider>()

    app.put(
      '/devices/current',
      {
        schema: {
          ...base,
          summary: 'The phone of this session, to warn it of what is due in shared spaces. Signing out forgets it. Send it again when something changes',
          body: z.strictObject({
            token: z.string().max(200).regex(/^Expo(?:nent)?PushToken\[[^\]\s]+\]$/, 'Use the token of expo-notifications.'),
            platform: z.enum(['ios', 'android']),
            timeZone: z.string().max(64).refine(isTimeZone, 'Use a time zone like America/La_Paz.'),
            language: z.enum(['es', 'en']),
            showsContent: z.boolean().default(false).describe('Whether the words of the memory are shown, also on a locked phone'),
          }),
        },
      },
      async (req, res) => {
        await devices.register(identityOf(req), req.body)
        return res.status(204).send()
      },
    )

    app.delete('/devices/current', { schema: { ...base, summary: 'Stop warning this phone' } }, async (req, res) => {
      await devices.forget(identityOf(req))
      return res.status(204).send()
    })
  }
}
