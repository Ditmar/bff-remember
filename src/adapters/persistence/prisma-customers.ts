import type { CustomerRepository, Page } from '../../application/ports.ts'
import type { Employee } from '../../domain/company.ts'
import type { Delivery } from '../../domain/channel.ts'
import type { Customer, CustomerMessage } from '../../domain/customer.ts'
import type { CustomerPulse, OverdueCommitment } from '../../domain/follow-up.ts'
import { Prisma } from '../../generated/prisma/client.ts'
import { customersOf, visibleTo } from './access.ts'
import type { PrismaClient } from './prisma.ts'

const lastMessage = { messages: { orderBy: [{ at: 'desc' }, { arrival: 'desc' }], take: 1 } } satisfies Prisma.CustomerInclude
type Row = Prisma.CustomerGetPayload<{ include: typeof lastMessage }>

export class PrismaCustomers implements CustomerRepository {
  constructor(private readonly db: PrismaClient) {}

  async list(...[who, { query, cursor, limit }]: Parameters<CustomerRepository['list']>): Promise<Page<Customer>> {
    const digits = query?.replace(/\D/g, '') ?? ''
    const contains = (value: string) => ({ contains: value.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' as const })
    const where: Prisma.CustomerWhereInput = {
      AND: [customersOf(who), query ? { OR: [{ name: contains(query) }, { email: contains(query) }, ...(digits.length >= 4 ? [{ phone: contains(digits) }] : [])] } : {}],
    }
    const [total, rows] = await Promise.all([
      this.db.customer.count({ where }),
      this.db.customer.findMany({
        where, include: lastMessage, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: limit + 1, skip: cursor ? Number(cursor) || 0 : 0,
      }),
    ])
    const from = Number(cursor) || 0
    return { items: rows.slice(0, limit).map(customerOf), next: rows.length > limit ? String(from + limit) : null, total }
  }

  async get(who: Employee, id: string): Promise<Customer | null> {
    const row = await this.db.customer.findFirst({ where: { AND: [customersOf(who), { id }] }, include: lastMessage })
    return row && customerOf(row)
  }

  async save(...[who, { lastMessageAt: _, createdAt, ...customer }, seenAt]: Parameters<CustomerRepository['save']>) {
    const { id, ...data } = customer
    const { spaceId } = who
    try {
      if (seenAt) {
        const { count } = await this.db.customer.updateMany({ where: { AND: [customersOf(who), { id, updatedAt: seenAt }] }, data })
        return count ? 'saved' as const : 'changed' as const
      }
      if (await this.db.customer.count({ where: { id } })) return 'exists' as const
      await this.db.customer.create({ data: { id, spaceId, createdAt, ...data } })
      return 'saved' as const
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error
      // Two tries at once, or a phone that another one has.
      return !seenAt && (await this.db.customer.count({ where: { id } })) ? 'exists' as const : 'same_phone' as const
    }
  }

  async delete(who: Employee, id: string): Promise<boolean> {
    return (await this.db.customer.deleteMany({ where: { AND: [customersOf(who), { id }] } })).count > 0
  }

  async messages(...[who, customerId, before, limit, channel]: Parameters<CustomerRepository['messages']>): Promise<CustomerMessage[]> {
    const rows = await this.db.customerMessage.findMany({
      where: { customerId, customer: customersOf(who), ...(before && { at: { lt: before } }), ...(channel && { channel }) }, orderBy: [{ at: 'desc' }, { arrival: 'desc' }], take: limit,
    })
    return rows.map(messageOf)
  }

  async message(who: Employee, customerId: string, id: string): Promise<CustomerMessage | null> {
    const row = await this.db.customerMessage.findFirst({ where: { id, customerId, customer: customersOf(who) } })
    return row && messageOf(row)
  }

  async addMessage(who: Employee, message: CustomerMessage): Promise<boolean> {
    // Asked again here: someone may have just stopped looking after them.
    if (!(await this.db.customer.count({ where: { AND: [customersOf(who), { id: message.customerId }] } }))) return false
    return (await this.db.customerMessage.createMany({ data: message, skipDuplicates: true })).count > 0
  }

  async lastReceived(who: Employee, customerId: string, channel: string): Promise<Date | null> {
    const last = await this.db.customerMessage.findFirst({ where: { customerId, channel, fromCustomer: true, customer: customersOf(who) }, orderBy: { at: 'desc' }, select: { at: true } })
    return last?.at ?? null
  }

  async setDelivery(id: string, known: Delivery | null, delivery: Delivery): Promise<void> {
    await this.db.customerMessage.updateMany({ where: { id, delivery: known }, data: { delivery } })
  }

  async clearMessages(who: Employee, customerId: string, channel: string): Promise<void> {
    await this.db.customerMessage.deleteMany({ where: { customerId, channel, customer: customersOf(who) } })
  }

  async pulse(who: Employee, now: Date): Promise<{ customers: CustomerPulse[]; commitments: OverdueCommitment[] }> {
    const [customers, memories] = await Promise.all([
      this.db.customer.findMany({ where: customersOf(who), include: lastMessage, take: 5_000 }),
      this.db.memory.findMany({
        where: { ...visibleTo(who.userId, now, who.spaceId), customer: customersOf(who), isTask: true, completedAt: null, dueAt: { lt: now } },
        select: { id: true, customerId: true, dueAt: true }, take: 1_000,
      }),
    ])
    return {
      customers: customers.map(({ id, name, responsibleId, createdAt, messages: [last] }) => ({
        id, name, responsibleId, createdAt, lastMessage: last ? { at: last.at, fromCustomer: last.fromCustomer } : null,
      })),
      commitments: memories.map(({ id, customerId, dueAt }) => ({ memoryId: id, customerId: customerId!, dueAt: dueAt! })),
    }
  }
}

const messageOf = ({ arrival: _, ...row }: Omit<CustomerMessage, 'delivery'> & { delivery: string | null; arrival: bigint }): CustomerMessage => ({ ...row, delivery: row.delivery as Delivery | null })

const customerOf = ({ id, name, phone, email, note, responsibleId, createdAt, updatedAt, messages: [last] }: Row): Customer => ({
  id, name, phone, email, note, responsibleId, createdAt, updatedAt, lastMessageAt: last?.at ?? null,
})
