import type { DealFilter, DealRepository } from '../../application/ports.ts'
import type { Employee } from '../../domain/company.ts'
import type { Deal, DealEvent, DealStatus } from '../../domain/deal.ts'
import type { Prisma } from '../../generated/prisma/client.ts'
import { customersOf } from './access.ts'
import type { PrismaClient } from './prisma.ts'
import { amountOf } from './prisma-companies.ts'

const whole = { customer: { select: { name: true, responsibleId: true } }, lines: { orderBy: { position: 'asc' } } } satisfies Prisma.DealInclude
type Row = Prisma.DealGetPayload<{ include: typeof whole }>

export class PrismaDeals implements DealRepository {
  constructor(private readonly db: PrismaClient) {}

  async list(who: Employee, { customerId, statuses, createdIn, soldIn, paid, limit }: DealFilter): Promise<Deal[]> {
    const during = ({ from, to }: { from: Date; to: Date }) => ({ gte: from, lt: to })
    const rows = await this.db.deal.findMany({
      where: {
        customer: customersOf(who),
        ...(customerId && { customerId }),
        ...(statuses && { status: { in: statuses } }),
        ...(createdIn && { createdAt: during(createdIn) }),
        ...(soldIn && {
          status: { in: ['agreed', 'delivered'] },
          // Going back from delivered to agreed is not selling it again.
          events: { some: { kind: 'status', to: 'agreed', from: { not: 'delivered' }, at: during(soldIn) } },
        }),
        ...(paid !== undefined && { paidAt: paid ? { not: null } : null }),
      },
      include: whole, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: limit,
    })
    return rows.map(dealOf)
  }

  async get(who: Employee, id: string): Promise<Deal | null> {
    const row = await this.db.deal.findFirst({ where: { id, customer: customersOf(who) }, include: whole })
    return row && dealOf(row)
  }

  async events(who: Employee, dealId: string): Promise<DealEvent[]> {
    const rows = await this.db.dealEvent.findMany({ where: { dealId, deal: { customer: customersOf(who) } }, orderBy: [{ at: 'asc' }, { id: 'asc' }] })
    return rows.map(({ id, kind, from, to, by, at, note, messageId }) => ({
      id, kind: kind as DealEvent['kind'], from: from as DealStatus | null, to: to as DealStatus | null, by, at, note, messageId,
    }))
  }

  async create(deal: Deal, event: DealEvent): Promise<boolean> {
    return this.db.$transaction(async (tx) => {
      const { count } = await tx.deal.createMany({ data: columns(deal), skipDuplicates: true })
      if (count === 0) return false
      await writeLines(tx, deal)
      await tx.dealEvent.create({ data: { ...event, dealId: deal.id } })
      return true
    })
  }

  async save(who: Employee, deal: Deal, seenAt: Date, event: DealEvent): Promise<boolean> {
    return this.db.$transaction(async (tx) => {
      const { count } = await tx.deal.updateMany({ where: { id: deal.id, updatedAt: seenAt, customer: customersOf(who) }, data: columns(deal) })
      if (count === 0) return false
      if (event.kind === 'edited') {
        await tx.dealLine.deleteMany({ where: { dealId: deal.id } })
        await writeLines(tx, deal)
      }
      await tx.dealEvent.create({ data: { ...event, dealId: deal.id } })
      return true
    })
  }
}

const writeLines = (tx: Prisma.TransactionClient, { id, lines }: Deal) =>
  tx.dealLine.createMany({ data: lines.map((line, position) => ({ ...line, dealId: id, position })) })

const columns = ({ id, customerId, status, statusAt, currency, deliveryOn, paymentOn, paidAt, note, details, messageId, createdBy, createdAt, updatedAt }: Deal) => ({
  id, customerId, status, statusAt, currency, paidAt, note, details, messageId, createdBy, createdAt, updatedAt,
  deliveryOn: deliveryOn && new Date(`${deliveryOn}T00:00:00Z`), paymentOn: paymentOn && new Date(`${paymentOn}T00:00:00Z`),
})

const day = (date: Date | null) => date && date.toISOString().slice(0, 10)
const dealOf = ({ customer, lines, deliveryOn, paymentOn, status, details, ...row }: Row): Deal => ({
  ...row,
  status: status as DealStatus, details: details as Record<string, string>,
  customerName: customer.name, responsibleId: customer.responsibleId,
  deliveryOn: day(deliveryOn), paymentOn: day(paymentOn),
  lines: lines.map(({ productId, description, quantity, unitPrice }) => ({ productId, description, quantity: amountOf(quantity)!, unitPrice: amountOf(unitPrice) })),
})
