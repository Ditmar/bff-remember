import type { FastifyPluginAsync, FastifyRequest } from 'fastify'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { identityOf, requireIdentity } from './identity.ts'
import { email, errorOutput, invitationOutput, receivedInvitationOutput, roles, spaceDetailOutput, spaceOutput, words } from './schemas.ts'
import type { Services } from './server.ts'

const base = { tags: ['spaces'], security: [{ token: [] }] }
const uuid = z.uuid().toLowerCase()
const params = z.object({ id: uuid })
const spaceName = words.min(1, 'Write a name.').max(60)
const personName = words.max(60).nullable().transform((name) => name || null).describe('What the others will see. null: their email')
const oneSpace = { 200: spaceDetailOutput, '4xx': errorOutput }

export function spaceRoutes({ members, spaces, identity }: Services): FastifyPluginAsync {
  const show = async (req: FastifyRequest, id: string) => {
    const me = identityOf(req).id
    const { space, members: people, invitations } = await members.see(me, id)
    return {
      ...space,
      members: people.map((person) => ({ ...person, isYou: person.userId === me })),
      invitations: invitations.map((one) => ({ ...one, expiresAt: one.expiresAt.toISOString() })),
    }
  }
  return async (root) => {
    requireIdentity(root, identity)
    const app = root.withTypeProvider<ZodTypeProvider>()

    app.get(
      '/spaces',
      { schema: { ...base, summary: 'The spaces of the person: the personal one first', response: { 200: z.object({ items: z.array(spaceOutput) }), '4xx': errorOutput } } },
      async (req) => ({ items: await spaces.list(identityOf(req).id) }),
    )

    app.post(
      '/spaces',
      {
        schema: {
          ...base,
          summary: 'Create a household or an organization. The email of the person has to be verified',
          body: z.strictObject({
            id: uuid.optional().describe('UUID made by the app; makes retries safe'),
            kind: z.enum(['household', 'organization']),
            name: spaceName,
            memberName: personName.default(null),
          }),
          response: { 201: spaceOutput, '4xx': errorOutput },
        },
      },
      async (req, res) => res.status(201).send(await members.create(identityOf(req), req.body)),
    )

    app.get('/spaces/:id', { schema: { ...base, summary: 'A space, with who is in it', params, response: oneSpace } }, async (req) => show(req, req.params.id))

    app.patch('/spaces/:id', { schema: { ...base, params, body: z.strictObject({ name: spaceName }), response: oneSpace } }, async (req) => {
      await members.rename(identityOf(req).id, req.params.id, req.body.name)
      return show(req, req.params.id)
    })

    const memberParams = z.object({ id: uuid, userId: uuid })
    app.patch(
      '/spaces/:id/members/:userId',
      {
        schema: {
          ...base,
          summary: 'Change what someone can do or, of oneself, the name',
          params: memberParams,
          body: z.strictObject({ role: z.enum(roles).optional(), name: personName.optional(), departmentId: uuid.nullable().optional() }),
          response: oneSpace,
        },
      },
      async (req) => {
        await members.edit(identityOf(req).id, req.params.id, req.params.userId, req.body)
        return show(req, req.params.id)
      },
    )

    app.delete(
      '/spaces/:id/members/:userId',
      {
        schema: {
          ...base,
          summary: 'Remove someone, or leave. What they shared with everyone stays; the rest of what they wrote goes to their personal space. Without people, the space is deleted',
          params: memberParams,
        },
      },
      async (req, res) => {
        await members.remove(identityOf(req).id, req.params.id, req.params.userId)
        return res.status(204).send()
      },
    )

    app.post(
      '/spaces/:id/invitations',
      {
        config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
        schema: {
          ...base,
          summary: 'Invite an email. No message is sent: whoever signs in with it sees the invitation. Inviting again starts its time over',
          params,
          body: z.strictObject({ email, role: z.enum(roles).default('member') }),
          response: { 201: invitationOutput, '4xx': errorOutput },
        },
      },
      async (req, res) => {
        const invitation = await members.invite(identityOf(req).id, req.params.id, req.body)
        return res.status(201).send({ ...invitation, expiresAt: invitation.expiresAt.toISOString() })
      },
    )

    app.delete('/spaces/:id/invitations/:invitationId', { schema: { ...base, params: z.object({ id: uuid, invitationId: uuid }) } }, async (req, res) => {
      await members.uninvite(identityOf(req).id, req.params.id, req.params.invitationId)
      return res.status(204).send()
    })

    app.get(
      '/invitations',
      {
        schema: {
          ...base,
          summary: 'Those that the person received',
          response: {
            200: z.object({
              items: z.array(receivedInvitationOutput),
              verified: z.boolean().describe('false: nobody proved to own that email, so there can be some that are not shown. Signing in with a code proves it'),
            }),
            '4xx': errorOutput,
          },
        },
      },
      async (req) => {
        const { items, verified } = await members.received(identityOf(req))
        return { verified, items: items.map((one) => ({ ...one, expiresAt: one.expiresAt.toISOString() })) }
      },
    )

    app.post(
      '/invitations/:id/accept',
      { schema: { ...base, params, body: z.strictObject({ name: personName.default(null) }).nullish(), response: { 200: spaceOutput, '4xx': errorOutput } } },
      async (req) => members.accept(identityOf(req), req.params.id, req.body?.name ?? null),
    )

    app.post('/invitations/:id/decline', { schema: { ...base, params } }, async (req, res) => {
      await members.decline(identityOf(req), req.params.id)
      return res.status(204).send()
    })
  }
}
