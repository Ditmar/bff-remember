import type { FastifyPluginAsync } from 'fastify'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { messageOutput, orderOutput, showMessage, showOrder } from './company-routes.ts'
import { identityOf, requireIdentity } from './identity.ts'
import { date, errorOutput, words } from './schemas.ts'
import type { Services } from './server.ts'

const base = { tags: ['simulator'], security: [{ token: [] }] }
const uuid = z.uuid().toLowerCase()
const params = z.object({ id: uuid, customerId: uuid })
const answers = <T extends z.ZodType>(output: T) => ({ 200: output, '4xx': errorOutput })
const PATH = '/spaces/:id/customers/:customerId/simulator'
const aFew = { rateLimit: { max: 20, timeWindow: '1 minute' } }

/** To try how it would be to talk with the customers of a company. It is behind a flag, and nothing is sent to anyone. */
export function simulatorRoutes({ customerChat, identity }: Services): FastifyPluginAsync {
  return async (root) => {
    requireIdentity(root, identity)
    const app = root.withTypeProvider<ZodTypeProvider>()

    app.get(PATH, {
      schema: {
        ...base, summary: 'A simulated conversation with a customer, the oldest first, and the limits of its channel', params,
        response: answers(z.object({
          items: z.array(messageOutput), openUntil: z.string().nullable().describe('Until when it can be answered. null if they never wrote'),
          limits: z.object({ windowHours: z.number(), text: z.number(), textWithButtons: z.number(), buttons: z.number(), buttonText: z.number() }),
        })),
      },
    }, async (req) => {
      const { messages, openUntil } = await customerChat.see(identityOf(req).id, req.params.id, req.params.customerId)
      return { items: messages.map(showMessage), openUntil: openUntil?.toISOString() ?? null, limits: customerChat.limits }
    })

    app.post(`${PATH}/received`, {
      schema: {
        ...base, summary: 'Write as if you were the customer', params,
        body: z.strictObject({ id: uuid.describe('Of the channel. The same one again is the same message'), text: words.min(1, 'Write something.').max(4_096), at: date.optional().describe('When they wrote it, if it arrives late') }),
        response: answers(z.object({ message: messageOutput, isRepeated: z.boolean(), order: orderOutput })),
      },
    }, async (req) => {
      const { message, isRepeated, order } = await customerChat.receive(identityOf(req).id, req.params.id, req.params.customerId, req.body)
      return { message: showMessage(message), isRepeated, order: showOrder(order) }
    })

    app.post(`${PATH}/replies`, {
      schema: {
        ...base, summary: 'Answer as the company, with the limits of the channel. It is sent to nobody', params,
        body: z.strictObject({ id: uuid, text: words.min(1, 'Write something.').max(10_000), buttons: z.array(words.max(200)).max(20).default([]) }),
        response: answers(messageOutput),
      },
    }, async (req) => showMessage(await customerChat.reply(identityOf(req).id, req.params.id, req.params.customerId, req.body)))

    app.post(`${PATH}/deliveries`, {
      schema: {
        ...base, summary: 'What the channel says of a message that was sent', params,
        body: z.strictObject({ messageId: uuid, delivery: z.enum(['sent', 'delivered', 'read', 'failed']) }), response: answers(messageOutput),
      },
    }, async (req) => showMessage(await customerChat.heard(identityOf(req).id, req.params.id, req.params.customerId, req.body.messageId, req.body.delivery)))

    app.post(`${PATH}/proposal`, {
      config: aFew,
      schema: {
        ...base, summary: 'What could be answered to the last message. A person decides if it is sent', params, body: z.strictObject({ language: z.enum(['es', 'en']) }),
        response: answers(z.object({ text: z.string(), buttons: z.array(z.string()), madeBy: z.enum(['ai', 'rules']) })),
      },
    }, (req) => customerChat.propose(identityOf(req).id, req.params.id, req.params.customerId, req.body.language))

    app.delete(PATH, { schema: { ...base, summary: 'Delete the simulated conversation', params } }, async (req, res) => {
      await customerChat.clear(identityOf(req).id, req.params.id, req.params.customerId)
      return res.status(204).send()
    })
  }
}
