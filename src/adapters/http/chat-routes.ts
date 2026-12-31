import type { FastifyPluginAsync } from 'fastify'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import type { ShownMessage } from '../../application/conversations.ts'
import { proposalOutput } from '../../application/tools/tool.ts'
import { isTimeZone } from '../../domain/zones.ts'
import { identityOf, requireIdentity } from './identity.ts'
import { date, errorOutput, repeatRule, spaceId, words } from './schemas.ts'
import type { Services } from './server.ts'

const base = { tags: ['chat'], security: [{ token: [] }] }
const messageOutput = z.object({
  id: z.string(),
  author: z.enum(['person', 'assistant']),
  text: z.string(),
  at: z.string(),
  replyTo: z.string().nullable(),
  isErased: z.boolean().describe('It told of a memory that was deleted, or that they can no longer see. It has no text'),
  reply: z
    .object({
      kind: z.string().describe('`answer`, `not_found`, `question`, `done`, `confirm`, `refused` or `unavailable`'),
      sources: z.array(z.object({ memoryId: z.string(), text: z.string() })).describe('The memories that it comes from, as they are now'),
      actions: z.array(z.object({
        id: z.string(), tool: z.string(),
        status: z.enum(['proposed', 'accepted', 'done', 'failed', 'cancelled', 'expired']),
        proposal: proposalOutput.nullable().describe('What to show before saying yes. null when it is over'),
        expiresAt: z.string(),
        memory: z.object({ id: z.string(), text: z.string(), due: z.object({ at: z.string(), hasTime: z.boolean(), repeat: repeatRule.optional() }).nullable().describe('While it is to be done') }).nullable().describe('What was saved, as it is now'),
        buttons: z.array(z.object({ id: z.string(), choice: z.enum(['accept', 'reject']) })).describe('To send back as `content` of type `button`. Only while it waits'),
      })).describe('What was really written, or waits for the person, as it is now. Show this, and not what the text says'),
    })
    .nullable()
    .describe('null in those of the person'),
})
const show = ({ at, reply, ...message }: ShownMessage) => ({
  ...message, at: at.toISOString(),
  reply: reply && { ...reply, actions: reply.actions.map(({ memory, ...action }) => ({
    ...action, expiresAt: action.expiresAt.toISOString(), memory: memory && { ...memory, due: memory.due && { ...memory.due, at: memory.due.at.toISOString() } },
  })) },
})

/** The chat of the app: the adapter of that channel. */
export function chatRoutes({ chat, identity }: Services): FastifyPluginAsync {
  return async (root) => {
    requireIdentity(root, identity)
    const app = root.withTypeProvider<ZodTypeProvider>()

    app.get(
      '/chat/messages',
      {
        schema: {
          ...base,
          summary: 'What the person and the assistant said in a space, the oldest first',
          querystring: z.object({ spaceId, limit: z.coerce.number().int().min(1).max(100).default(50), before: date.optional().describe('The `at` of the first one that they have, for those before it') }),
          response: { 200: z.object({ items: z.array(messageOutput) }), '4xx': errorOutput },
        },
      },
      async (req) => {
        const { spaceId, limit, before } = req.query
        return { items: (await chat.list({ userId: identityOf(req).id, spaceId }, 'app', limit, before)).map(show) }
      },
    )

    app.post(
      '/chat/messages',
      {
        config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
        schema: {
          ...base,
          summary: 'Say something to the assistant, or press a button that it sent. It can take a minute. Sending the same `id` again gives the same answer',
          body: z.strictObject({
            id: z.uuid().toLowerCase().describe('Made by whoever sends it, once for each message'),
            spaceId,
            language: z.enum(['es', 'en']),
            timeZone: z.string().max(60).refine(isTimeZone, 'Use a time zone such as America/La_Paz.'),
            mentioned: z.strictObject({ at: date, hasTime: z.boolean() }).nullable().optional().describe('The date to come that the phone read in the text, if there is only one'),
            content: z.discriminatedUnion('type', [
              z.strictObject({ type: z.literal('text'), text: words.min(1, 'Write something.').max(2_000) }),
              z.strictObject({ type: z.literal('button'), button: z.string().max(200) }),
            ]),
          }),
          response: { 200: z.object({ status: z.literal('answered'), message: messageOutput }), 202: z.object({ status: z.literal('busy') }), '4xx': errorOutput },
        },
      },
      async (req, res) => {
        const { spaceId, ...message } = req.body
        const said = await chat.receive({ ...message, channel: 'app', principal: { userId: identityOf(req).id, spaceId } })
        return said.status === 'busy' ? res.status(202).send({ status: 'busy' as const }) : res.status(200).send({ status: 'answered' as const, message: show(said.message) })
      },
    )

    app.delete('/chat/messages', { schema: { ...base, summary: 'Delete the conversation of a space. What was saved in it stays', querystring: z.object({ spaceId }) } }, async (req, res) => {
      await chat.clear({ userId: identityOf(req).id, spaceId: req.query.spaceId }, 'app')
      return res.status(204).send()
    })
  }
}
