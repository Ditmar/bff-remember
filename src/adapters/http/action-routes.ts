import type { FastifyPluginAsync } from 'fastify'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { proposalOutput } from '../../application/tools/tool.ts'
import { type Action, fingerprintOf } from '../../domain/action.ts'
import { identityOf, requireIdentity } from './identity.ts'
import { errorOutput } from './schemas.ts'
import type { Services } from './server.ts'

const base = { tags: ['actions'], security: [{ token: [] }] }
const params = z.object({ id: z.uuid().toLowerCase() })
const actionOutput = z.object({
  id: z.string(),
  spaceId: z.string(),
  tool: z.string(),
  origin: z.string().describe('Who asked: `agent` or `mcp`'),
  status: z.enum(['proposed', 'accepted', 'done', 'failed', 'cancelled', 'expired']).describe('`accepted`: it is being done, or it stopped halfway and saying yes again goes on'),
  needsConfirmation: z.boolean(),
  error: z.string().nullable(),
  memoryId: z.string().nullable().describe('It may no longer exist'),
  proposal: proposalOutput.nullable().describe('What to show before saying yes. null when it is over'),
  fingerprint: z.string().describe('Of what the person sees. Saying yes sends it back'),
  createdAt: z.string(),
  expiresAt: z.string(),
  finishedAt: z.string().nullable(),
})
const oneAction = { 200: actionOutput, '4xx': errorOutput }
const show = (action: Action) => ({
  ...action, fingerprint: fingerprintOf(action), createdAt: action.createdAt.toISOString(),
  expiresAt: action.expiresAt.toISOString(), finishedAt: action.finishedAt?.toISOString() ?? null,
})

/** What an AI asked to write in the name of the person. Only they say yes, here, with their session. */
export function actionRoutes({ actions, identity }: Services): FastifyPluginAsync {
  return async (root) => {
    requireIdentity(root, identity)
    const app = root.withTypeProvider<ZodTypeProvider>()

    app.get(
      '/actions',
      { schema: { ...base, summary: 'What an AI asked to write for the person, the newest first', response: { 200: z.object({ items: z.array(actionOutput) }), '4xx': errorOutput } } },
      async (req) => ({ items: (await actions.list(identityOf(req).id, 50)).map(show) }),
    )

    app.get('/actions/:id', { schema: { ...base, params, response: oneAction } }, async (req) => show(await actions.get(identityOf(req).id, req.params.id)))

    app.post(
      '/actions/:id/confirm',
      { schema: { ...base, summary: 'Say yes to what was shown. It can be repeated: it is done once', params, body: z.strictObject({ fingerprint: z.string().max(100) }), response: oneAction } },
      async (req) => show(await actions.confirm(identityOf(req).id, req.params.id, req.body.fingerprint)),
    )

    app.post('/actions/:id/cancel', { schema: { ...base, params, response: oneAction } }, async (req) => show(await actions.cancel(identityOf(req).id, req.params.id)))
  }
}
