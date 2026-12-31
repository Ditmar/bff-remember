import type { FastifyPluginAsync } from 'fastify'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { identityOf, requireIdentity } from './identity.ts'
import { errorOutput, spaceId, words } from './schemas.ts'
import type { Services } from './server.ts'

const base = { tags: ['loans'], security: [{ token: [] }] }
const name = words.min(1).max(120)
const aliasOutput = z.object({ id: z.string(), kind: z.enum(['person', 'thing']), alias: z.string(), name: z.string() })
const said = { memoryId: z.string(), factId: z.string(), thing: z.string(), person: z.string().nullable() }

export function loanRoutes({ identity, loans, spaces }: Services): FastifyPluginAsync {
  return async (root) => {
    requireIdentity(root, identity)
    const app = root.withTypeProvider<ZodTypeProvider>()

    app.get(
      '/loans',
      {
        schema: {
          ...base,
          summary: 'What is lent and borrowed, worked out from the memories that the person can see',
          querystring: z.object({ spaceId }),
          response: {
            200: z.object({
              open: z.array(
                z.object({
                  ...said,
                  direction: z.enum(['lent', 'borrowed']),
                  since: z.string(),
                  certain: z.boolean().describe('false: show it as a proposal. Nobody confirmed it, or something was guessed'),
                }),
              ),
              questions: z
                .array(z.object({ ...said, about: z.enum(['person', 'loan', 'not_found']), options: z.array(z.string()) }))
                .describe('What only a person can say. It is answered by confirming that fact with the right `person` or `thing`'),
            }),
            '4xx': errorOutput,
          },
        },
      },
      async (req) => {
        const { open, questions } = await loans.list(await spaces.enter(identityOf(req).id, req.query.spaceId))
        return { open: open.map((loan) => ({ ...loan, since: loan.since.toISOString() })), questions }
      },
    )

    app.get(
      '/aliases',
      { schema: { ...base, querystring: z.object({ spaceId }), response: { 200: z.object({ items: z.array(aliasOutput) }), '4xx': errorOutput } } },
      async (req) => ({ items: await loans.aliases(await spaces.enter(identityOf(req).id, req.query.spaceId)) }),
    )

    app.post(
      '/aliases',
      {
        schema: {
          ...base,
          summary: 'Say that two names are the same person or thing. Only who says it uses it',
          body: z.strictObject({ spaceId, kind: z.enum(['person', 'thing']), alias: name, name }),
          response: { 200: aliasOutput, '4xx': errorOutput },
        },
      },
      async (req) => {
        const { spaceId, ...alias } = req.body
        return loans.setAlias(await spaces.enter(identityOf(req).id, spaceId), alias)
      },
    )

    app.delete('/aliases/:id', { schema: { ...base, params: z.object({ id: z.uuid().toLowerCase() }) } }, async (req, res) => {
      await loans.removeAlias(identityOf(req).id, req.params.id)
      return res.status(204).send()
    })
  }
}
