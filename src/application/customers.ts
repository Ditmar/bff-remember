import { randomUUID } from 'node:crypto'
import { type Employee, need } from '../domain/company.ts'
import type { Customer, CustomerMessage } from '../domain/customer.ts'
import { AppError } from '../domain/errors.ts'
import { type OrderRead, readOrder } from '../domain/order-reader.ts'
import { dayIn } from '../domain/zones.ts'
import { after, type AtWork, checkWritten, type Companies, taken } from './companies.ts'
import type { Clock, CompanyRepository, CustomerRepository, Page, PhoneNumbers } from './ports.ts'
import type { Spaces } from './spaces.ts'

export interface CustomerInput {
  name: string
  phone: string | null
  email: string | null
  note: string | null
  /** Without it, who creates them looks after them. */
  responsibleId?: string | null | undefined
}

/** The customers of a company and what was said with them. */
export class Customers {
  constructor(
    private readonly companies: Companies,
    private readonly repository: CustomerRepository,
    private readonly catalogue: Pick<CompanyRepository, 'products'>,
    private readonly spaces: Spaces,
    private readonly phones: PhoneNumbers,
    private readonly clock: Clock = () => new Date(),
  ) {}

  async list(userId: string, spaceId: string, filter: Parameters<CustomerRepository['list']>[1]): Promise<Page<Customer>> {
    return this.repository.list((await this.companies.enter(userId, spaceId)).who, filter)
  }

  async get(userId: string, spaceId: string, id: string): Promise<{ at: AtWork; customer: Customer }> {
    const at = await this.companies.enter(userId, spaceId)
    return { at, customer: await this.find(at.who, id) }
  }

  /** Without `seenAt` it is a new one, and sending it again changes nothing. */
  async save(userId: string, spaceId: string, id: string, { responsibleId, ...input }: CustomerInput, seenAt: Date | null): Promise<Customer> {
    const { who, company } = await this.companies.enter(userId, spaceId)
    need(who, 'sell')
    const current = seenAt && (await this.find(who, id))
    const responsible = responsibleId === undefined ? (current ? current.responsibleId : userId) : responsibleId
    if (responsible !== (current ? current.responsibleId : userId)) {
      // Otherwise they would lose it from sight, or take it from another.
      need(who, 'see_all')
      if (responsible && !(await this.spaces.areMembers(spaceId, [responsible]))) throw new AppError('invalid_input', 'Choose someone of the company.')
    }
    const now = after(seenAt, this.clock())
    const phone = input.phone && (this.phones.toE164(input.phone, company.settings.region) ?? input.phone)
    const written = await this.repository.save(who, { ...input, id, phone, responsibleId: responsible, createdAt: current?.createdAt ?? now, updatedAt: now, lastMessageAt: null }, seenAt)
    if (written === 'same_phone') throw new AppError('conflict', 'Another customer has that phone.', { phone: 'Another customer has it.' })
    checkWritten(written)
    const saved = await this.repository.get(who, id)
    if (!saved) throw taken()
    return saved
  }

  /** With their messages and orders. The memories about them stay. */
  async delete(userId: string, spaceId: string, id: string): Promise<void> {
    const { who } = await this.companies.enter(userId, spaceId)
    await this.find(who, id)
    need(who, 'delete')
    await this.repository.delete(who, id)
  }

  async messages(userId: string, spaceId: string, id: string, before: Date | undefined, limit: number): Promise<CustomerMessage[]> {
    const { at } = await this.get(userId, spaceId, id)
    return this.repository.messages(at.who, id, before, limit)
  }

  /** Writes down something that was said by phone, in the shop or in another application. It sends nothing. */
  async record(
    userId: string, spaceId: string, customerId: string,
    { id = randomUUID(), fromCustomer, text, at: said }: { id?: string | undefined; fromCustomer: boolean; text: string; at?: Date | undefined },
  ): Promise<{ message: CustomerMessage; order: OrderRead | null }> {
    const { at } = await this.get(userId, spaceId, customerId)
    need(at.who, 'sell')
    const now = this.clock()
    const message: CustomerMessage = { id, customerId, fromCustomer, text, at: said && said < now ? said : now, channel: 'manual', recordedBy: userId, delivery: null, buttons: [] }
    const isNew = await this.repository.addMessage(at.who, message)
    const saved = isNew ? message : await this.repository.message(at.who, customerId, id)
    if (!saved) throw taken()
    return { message: saved, order: await this.read(at, saved) }
  }

  /** What the customer seems to ask for in that message. Only a person makes it an order. */
  async orderIn(userId: string, spaceId: string, customerId: string, messageId: string): Promise<OrderRead | null> {
    const { at } = await this.get(userId, spaceId, customerId)
    const message = await this.repository.message(at.who, customerId, messageId)
    if (!message) throw new AppError('not_found', "We couldn't find that message.")
    return this.read(at, message)
  }

  /** For the memories that are about one. */
  readonly check = async ({ userId, spaceId }: { userId: string; spaceId: string }, customerId: string): Promise<void> => {
    await this.get(userId, spaceId, customerId)
  }

  private async read({ company: { settings }, who }: AtWork, { fromCustomer, text, at }: CustomerMessage): Promise<OrderRead | null> {
    if (!fromCustomer) return null
    const products = (await this.catalogue.products(who.spaceId)).filter(({ archivedAt }) => !archivedAt)
    // "Friday" is the one after they wrote it, not after someone reads it.
    return readOrder(text, { products, currency: settings.currency, today: dayIn(at, settings.timeZone) })
  }

  private async find(who: Employee, id: string): Promise<Customer> {
    const customer = await this.repository.get(who, id)
    if (!customer) throw new AppError('not_found', "We couldn't find that customer.")
    return customer
  }
}
