import type { FastifyPluginAsync } from 'fastify'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import type { AtWork } from '../../application/companies.ts'
import { companyPermissions, configurableRoles } from '../../domain/company.ts'
import type { Customer, CustomerMessage, Product } from '../../domain/customer.ts'
import { type Deal, type DealEvent, type DealLine, dealStatuses, lineTotal, nextStatuses, totalOf } from '../../domain/deal.ts'
import { followUpKinds } from '../../domain/follow-up.ts'
import { trimmed } from '../../domain/money.ts'
import type { OrderRead } from '../../domain/order-reader.ts'
import { identityOf, requireIdentity } from './identity.ts'
import { date, email, errorOutput, words } from './schemas.ts'
import type { Services } from './server.ts'

const base = { tags: ['companies'], security: [{ token: [] }] }
const uuid = z.uuid().toLowerCase()
const orNull = (max: number) => words.max(max).nullable().default(null).transform((value) => value || null)
const name = words.min(1, 'Write a name.').max(120)
const currency = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Use three letters, such as BOB.')
/** Text and not a number, so that no cent is lost on the way. */
const amount = (whole: number, decimals: number) =>
  z.string().trim().regex(new RegExp(`^\\d{1,${whole}}(\\.\\d{1,${decimals}})?$`), 'Write an amount such as 1250.50.').transform(trimmed)
const day = z.iso.date('Use a day such as 2027-01-08.').refine((value) => value >= '2000' && value < '3000', 'Choose another day.')
const seenAt = date.describe('`updatedAt` as last received. If it has changed since then, the answer is 409')

const settings = z.strictObject({
  currency, timeZone: z.string().max(60), region: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/),
  fields: z.array(words.min(1).max(40)).max(8).refine((all) => new Set(all).size === all.length, 'Two have the same name.')
    .describe('What this trade writes down of each order, such as the plate of a car'),
  unansweredHours: z.int().min(1).max(720), quoteDays: z.int().min(1).max(365), deliveryDays: z.int().min(0).max(60), silentDays: z.int().min(1).max(730),
})
const permission = z.enum(companyPermissions)
const table = z.strictObject(Object.fromEntries(configurableRoles.map((role) => [role, z.array(permission)])) as Record<(typeof configurableRoles)[number], z.ZodArray<typeof permission>>)
const companyOutput = z.object({
  settings: z.object(settings.shape), permissions: table, can: z.array(permission).describe('What the person who asks can do'),
  departments: z.array(z.object({ id: z.string(), name: z.string() })),
})

const line = z.strictObject({
  productId: uuid.nullable().default(null), description: name,
  quantity: amount(9, 3).refine((value) => Number(value) > 0, 'Write how many.'), unitPrice: amount(9, 4).nullable().default(null),
})
/** The ends of what can be kept. */
const fits = (lines: DealLine[]) => lines.every((one) => {
  try {
    return (lineTotal(one)?.length ?? 0) <= 18
  } catch {
    // An amount that is not one was refused already.
    return true
  }
})
const dealInput = {
  lines: z.array(line).min(1, 'Write what it is.').max(100).refine(fits, 'It is too much.'),
  currency, deliveryOn: day.nullable().default(null), paymentOn: day.nullable().default(null), note: orNull(2000),
  details: z.record(words.min(1).max(40), words.max(200)).default({}).describe('By the names in `settings.fields`'),
}
const lineOutput = z.object({ productId: z.string().nullable(), description: z.string(), quantity: z.string(), unitPrice: z.string().nullable(), total: z.string().nullable() })
const statusEnum = z.enum(dealStatuses)
const dealOutput = z.object({
  id: z.string(), customerId: z.string(), customerName: z.string(), responsibleId: z.string().nullable(), status: statusEnum,
  next: z.array(statusEnum).describe('Where it can go from here'),
  lines: z.array(lineOutput), currency: z.string(), total: z.string().nullable().describe('null while a price is missing'),
  deliveryOn: z.string().nullable(), paymentOn: z.string().nullable(), note: z.string().nullable(), details: z.record(z.string(), z.string()),
  messageId: z.string().nullable().describe('The message of the customer that started it'), createdBy: z.string().nullable(),
  createdAt: z.string(), updatedAt: z.string(), statusAt: z.string(), paidAt: z.string().nullable(),
})
const eventOutput = z.object({
  id: z.string(), kind: z.enum(['created', 'status', 'edited', 'paid', 'unpaid']), from: statusEnum.nullable(), to: statusEnum.nullable(),
  by: z.string().nullable(), at: z.string(), note: z.string().nullable(), messageId: z.string().nullable(),
})
const oneDeal = z.object({ deal: dealOutput, events: z.array(eventOutput).describe('All that happened with it, in order. Nothing changes them') })
const productOutput = z.object({ id: z.string(), name: z.string(), unitPrice: z.string().nullable(), currency: z.string(), archived: z.boolean(), updatedAt: z.string() })
const customerOutput = z.object({
  id: z.string(), name: z.string(), phone: z.string().nullable(), email: z.string().nullable(), note: z.string().nullable(),
  responsibleId: z.string().nullable(), createdAt: z.string(), updatedAt: z.string(), lastMessageAt: z.string().nullable(),
})
export const messageOutput = z.object({
  id: z.string(), fromCustomer: z.boolean().describe('false: someone of the company said it'), text: z.string(), at: z.string(),
  channel: z.string().describe('`manual`: an employee wrote it down'), recordedBy: z.string().nullable(),
  delivery: z.enum(['sent', 'delivered', 'read', 'failed']).nullable().describe('Of what was sent by a channel'), buttons: z.array(z.string()).describe('What the customer could press'),
})
export const orderOutput = z
  .object({ lines: z.array(lineOutput), currency: z.string(), total: z.string().nullable(), deliveryOn: z.string().nullable() })
  .nullable()
  .describe('What the customer seems to ask for. It creates nothing: a person decides')
const sum = z.object({ currency: z.string(), total: z.string(), count: z.number() })

const at = z.object({ id: uuid })
const atOne = z.object({ id: uuid, itemId: uuid })
const answers = <T extends z.ZodType>(ok: T) => ({ 200: ok, '4xx': errorOutput })

const showLine = (one: DealLine) => ({ ...one, total: lineTotal(one) })
const iso = (value: Date | null) => value?.toISOString() ?? null
const showDeal = (deal: Deal) => ({
  ...deal, next: nextStatuses(deal.status), lines: deal.lines.map(showLine), total: totalOf(deal.lines),
  createdAt: deal.createdAt.toISOString(), updatedAt: deal.updatedAt.toISOString(), statusAt: deal.statusAt.toISOString(), paidAt: iso(deal.paidAt),
})
const showWhole = ({ deal, events }: { deal: Deal; events: DealEvent[] }) => ({ deal: showDeal(deal), events: events.map((one) => ({ ...one, at: one.at.toISOString() })) })
const showProduct = ({ archivedAt, updatedAt, ...product }: Product) => ({ ...product, archived: archivedAt !== null, updatedAt: updatedAt.toISOString() })
const showCustomer = (one: Customer) => ({ ...one, createdAt: one.createdAt.toISOString(), updatedAt: one.updatedAt.toISOString(), lastMessageAt: iso(one.lastMessageAt) })
export const showMessage = (one: CustomerMessage) => ({ ...one, at: one.at.toISOString() })
export const showOrder = (order: OrderRead | null) => order && { ...order, lines: order.lines.map(showLine), total: totalOf(order.lines) }
const showCompany = ({ company, who }: AtWork) => ({ ...company, can: [...who.can] })

export function companyRoutes({ companies, customers, deals, identity }: Services): FastifyPluginAsync {
  return async (root) => {
    requireIdentity(root, identity)
    const app = root.withTypeProvider<ZodTypeProvider>()

    app.get('/spaces/:id/company', { schema: { ...base, summary: 'How the company works and what the person can do in it', params: at, response: answers(companyOutput) } }, async (req) =>
      showCompany(await companies.enter(identityOf(req).id, req.params.id)))

    app.patch('/spaces/:id/company', {
      schema: {
        ...base, summary: 'Change its settings or what each role can do. Only owners and administrators', params: at,
        body: z.strictObject({ settings: settings.partial().optional(), permissions: table.partial().optional() }), response: answers(companyOutput),
      },
    }, async (req) => showCompany(await companies.change(identityOf(req).id, req.params.id, req.body as Parameters<typeof companies.change>[2])))

    app.put('/spaces/:id/departments/:itemId', { schema: { ...base, params: atOne, body: z.strictObject({ name }) } }, async (req, res) => {
      await companies.saveDepartment(identityOf(req).id, req.params.id, { id: req.params.itemId, name: req.body.name })
      return res.status(204).send()
    })
    app.delete('/spaces/:id/departments/:itemId', { schema: { ...base, params: atOne } }, async (req, res) => {
      await companies.removeDepartment(identityOf(req).id, req.params.id, req.params.itemId)
      return res.status(204).send()
    })

    app.get('/spaces/:id/products', { schema: { ...base, summary: 'Products and services, by name', params: at, response: answers(z.object({ items: z.array(productOutput) })) } }, async (req) =>
      ({ items: (await companies.products(identityOf(req).id, req.params.id)).map(showProduct) }))
    app.put('/spaces/:id/products/:itemId', {
      schema: {
        ...base, summary: 'Create or change a product. Without `updatedAt` it is a new one, and sending it again changes nothing', params: atOne,
        body: z.strictObject({ name, unitPrice: amount(9, 4).nullable(), currency, archived: z.boolean().default(false), updatedAt: seenAt.optional() }),
        response: answers(productOutput),
      },
    }, async (req) => {
      const { updatedAt, ...product } = req.body
      return showProduct(await companies.saveProduct(identityOf(req).id, req.params.id, { ...product, id: req.params.itemId, seenAt: updatedAt ?? null }))
    })

    app.get('/spaces/:id/customers', {
      schema: {
        ...base, summary: 'By name. Whoever can’t see them all gets those they look after', params: at,
        querystring: z.object({ q: words.max(120).optional(), cursor: z.string().regex(/^\d{1,7}$/).optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }),
        response: answers(z.object({ items: z.array(customerOutput), next: z.string().nullable(), total: z.number() })),
      },
    }, async (req) => {
      const { q, cursor, limit } = req.query
      const page = await customers.list(identityOf(req).id, req.params.id, { query: q, cursor, limit })
      return { ...page, items: page.items.map(showCustomer) }
    })
    app.get('/spaces/:id/customers/:itemId', { schema: { ...base, params: atOne, response: answers(customerOutput) } }, async (req) =>
      showCustomer((await customers.get(identityOf(req).id, req.params.id, req.params.itemId)).customer))
    app.put('/spaces/:id/customers/:itemId', {
      schema: {
        ...base, summary: 'Create or change a customer. Without `updatedAt` it is a new one, and sending it again changes nothing', params: atOne,
        body: z.strictObject({
          name, email: email.nullable().default(null), note: orNull(2000), updatedAt: seenAt.optional(),
          phone: z.string().trim().regex(/^\+?[\d\s().-]{5,25}$/, 'Check the phone.').transform((v) => v.replace(/[^\d+]/g, '')).nullable().default(null),
          responsibleId: uuid.nullable().optional().describe('The employee who looks after them. Without it, who creates them'),
        }),
        response: answers(customerOutput),
      },
    }, async (req) => {
      const { updatedAt, ...input } = req.body
      return showCustomer(await customers.save(identityOf(req).id, req.params.id, req.params.itemId, input, updatedAt ?? null))
    })
    app.delete('/spaces/:id/customers/:itemId', { schema: { ...base, summary: 'With their messages and orders', params: atOne } }, async (req, res) => {
      await customers.delete(identityOf(req).id, req.params.id, req.params.itemId)
      return res.status(204).send()
    })

    app.get('/spaces/:id/customers/:itemId/messages', {
      schema: {
        ...base, summary: 'What was said with them, the newest first', params: atOne,
        querystring: z.object({ before: date.optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }),
        response: answers(z.object({ items: z.array(messageOutput) })),
      },
    }, async (req) => ({ items: (await customers.messages(identityOf(req).id, req.params.id, req.params.itemId, req.query.before, req.query.limit)).map(showMessage) }))
    app.post('/spaces/:id/customers/:itemId/messages', {
      schema: {
        ...base, summary: 'Write down something that was said by another way. It sends nothing to the customer', params: atOne,
        body: z.strictObject({ id: uuid.optional(), fromCustomer: z.boolean(), text: words.min(1, 'Write what was said.').max(4000), at: date.optional() }),
        response: answers(z.object({ message: messageOutput, order: orderOutput })),
      },
    }, async (req) => {
      const { message, order } = await customers.record(identityOf(req).id, req.params.id, req.params.itemId, req.body)
      return { message: showMessage(message), order: showOrder(order) }
    })
    app.get('/spaces/:id/customers/:itemId/messages/:messageId/order', {
      schema: { ...base, params: atOne.extend({ messageId: uuid }), response: answers(z.object({ order: orderOutput })) },
    }, async (req) => ({ order: showOrder(await customers.orderIn(identityOf(req).id, req.params.id, req.params.itemId, req.params.messageId)) }))

    app.get('/spaces/:id/deals', {
      schema: {
        ...base, summary: 'Requests, quotes and orders, the newest first', params: at,
        querystring: z.object({ customerId: uuid.optional(), status: z.union([statusEnum, z.array(statusEnum)]).optional(), limit: z.coerce.number().int().min(1).max(200).default(100) }),
        response: answers(z.object({ items: z.array(dealOutput) })),
      },
    }, async (req) => {
      const { customerId, status, limit } = req.query
      const found = await deals.list(identityOf(req).id, req.params.id, { customerId, limit, ...(status && { statuses: [status].flat() }) })
      return { items: found.map(showDeal) }
    })
    app.get('/spaces/:id/deals/:itemId', { schema: { ...base, params: atOne, response: answers(oneDeal) } }, async (req) =>
      showWhole(await deals.get(identityOf(req).id, req.params.id, req.params.itemId)))
    app.post('/spaces/:id/deals/:itemId', {
      schema: {
        ...base, summary: 'Create a request with that id. Sending it again changes nothing', params: atOne,
        body: z.strictObject({ ...dealInput, customerId: uuid, messageId: uuid.nullable().default(null) }), response: answers(oneDeal),
      },
    }, async (req) => showWhole(await deals.create(identityOf(req).id, req.params.id, req.params.itemId, req.body)))
    app.patch('/spaces/:id/deals/:itemId', {
      schema: { ...base, summary: 'Change it, while it is not agreed', params: atOne, body: z.strictObject({ ...dealInput, updatedAt: seenAt }), response: answers(oneDeal) },
    }, async (req) => {
      const { updatedAt, ...input } = req.body
      return showWhole(await deals.edit(identityOf(req).id, req.params.id, req.params.itemId, input, updatedAt))
    })
    app.post('/spaces/:id/deals/:itemId/status', {
      schema: {
        ...base, summary: 'Quote it, agree it, deliver it or lose it. To agree it, `note` or `messageId` has to say how the customer confirmed it', params: atOne,
        body: z.strictObject({ to: statusEnum, note: orNull(500), messageId: uuid.nullable().default(null), updatedAt: seenAt }), response: answers(oneDeal),
      },
    }, async (req) => {
      const { to, note, messageId, updatedAt } = req.body
      return showWhole(await deals.setStatus(identityOf(req).id, req.params.id, req.params.itemId, to, { note, messageId }, updatedAt))
    })
    app.post('/spaces/:id/deals/:itemId/payment', {
      schema: { ...base, summary: 'Say whether it was paid. It charges nothing', params: atOne, body: z.strictObject({ paid: z.boolean(), note: orNull(500), updatedAt: seenAt }), response: answers(oneDeal) },
    }, async (req) => showWhole(await deals.setPaid(identityOf(req).id, req.params.id, req.params.itemId, req.body.paid, req.body.note, req.body.updatedAt)))

    app.get('/spaces/:id/follow-ups', {
      schema: {
        ...base, summary: 'What needs attention, the late ones first. Nothing is ever sent to a customer', params: at,
        response: answers(z.object({
          items: z.array(z.object({
            kind: z.enum(followUpKinds), customerId: z.string(), customerName: z.string(), responsibleId: z.string().nullable(), dealId: z.string().nullable(), memoryId: z.string().nullable(),
            at: z.string().describe('Since when it waits. Of `delivery` and `payment` with a day, that day in UTC'), late: z.boolean(),
          })),
        })),
      },
    }, async (req) => ({ items: (await deals.followUps(identityOf(req).id, req.params.id)).map((one) => ({ ...one, at: one.at.toISOString() })) }))

    app.get('/spaces/:id/report', {
      schema: {
        ...base, summary: 'What was asked for, sold and is to be collected. Currencies are never added together', params: at,
        querystring: z.object({ from: day, to: day }).refine(({ from, to }) => from <= to, { path: ['to'], message: 'It has to be after from.' }),
        response: answers(z.object({
          created: z.object(Object.fromEntries(dealStatuses.map((status) => [status, z.number()])) as Record<(typeof dealStatuses)[number], z.ZodNumber>),
          sold: z.array(sum), toCollect: z.array(sum),
          bySeller: z.array(z.object({ userId: z.string().nullable(), count: z.number(), sold: z.array(sum) })),
          byProduct: z.array(z.object({ description: z.string(), count: z.number(), sold: z.array(sum) })),
        })),
      },
    }, async (req) => deals.report(identityOf(req).id, req.params.id, req.query.from, req.query.to))
  }
}
