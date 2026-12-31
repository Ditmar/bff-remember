import { randomUUID } from 'node:crypto'
import { type Employee, need } from '../domain/company.ts'
import { checkEditable, checkStatus, type Deal, type DealEvent, type DealInput, type DealStatus, type Evidence } from '../domain/deal.ts'
import { AppError } from '../domain/errors.ts'
import { type FollowUp, followUpsOf, type Report, reportOf } from '../domain/follow-up.ts'
import { instantAt } from '../domain/zones.ts'
import { after, type AtWork, type Companies, taken } from './companies.ts'
import type { Clock, CompanyRepository, CustomerRepository, DealFilter, DealRepository } from './ports.ts'

/** More than a small company has open. */
const MOST = 2_000

/** Requests, quotes and orders, and what they need from someone. */
export class Deals {
  constructor(
    private readonly companies: Companies,
    private readonly repository: DealRepository,
    private readonly customers: CustomerRepository,
    private readonly catalogue: Pick<CompanyRepository, 'products'>,
    private readonly clock: Clock = () => new Date(),
  ) {}

  async list(userId: string, spaceId: string, filter: DealFilter): Promise<Deal[]> {
    return this.repository.list((await this.companies.enter(userId, spaceId)).who, filter)
  }

  async get(userId: string, spaceId: string, id: string): Promise<{ deal: Deal; events: DealEvent[] }> {
    const { who } = await this.companies.enter(userId, spaceId)
    return this.show(who, id)
  }

  /** It starts as a request. Sending it again changes nothing. */
  async create(userId: string, spaceId: string, id: string, { customerId, messageId, ...input }: DealInput & { customerId: string; messageId: string | null }): Promise<{ deal: Deal; events: DealEvent[] }> {
    const at = await this.companies.enter(userId, spaceId)
    need(at.who, 'sell')
    if (await this.repository.get(at.who, id)) return this.show(at.who, id)
    const customer = await this.customers.get(at.who, customerId)
    if (!customer) throw new AppError('not_found', "We couldn't find that customer.")
    await this.check(at, input)
    if (messageId) await this.checkMessage(at.who, customerId, messageId)
    const now = this.clock()
    const deal: Deal = {
      ...input, id, customerId, customerName: customer.name, responsibleId: customer.responsibleId, messageId, status: 'request',
      statusAt: now, createdBy: userId, createdAt: now, updatedAt: now, paidAt: null,
    }
    if (!(await this.repository.create(deal, event('created', userId, now, { to: 'request', messageId })))) throw taken()
    return this.show(at.who, id)
  }

  edit(userId: string, spaceId: string, id: string, input: DealInput, seenAt: Date): Promise<{ deal: Deal; events: DealEvent[] }> {
    return this.change(userId, spaceId, id, seenAt, async (at, deal, now) => {
      need(at.who, 'sell')
      checkEditable(deal)
      await this.check(at, input)
      return [{ ...deal, ...input }, event('edited', userId, now)]
    })
  }

  setStatus(userId: string, spaceId: string, id: string, to: DealStatus, evidence: Evidence, seenAt: Date): Promise<{ deal: Deal; events: DealEvent[] }> {
    return this.change(userId, spaceId, id, seenAt, async ({ who }, deal, now) => {
      checkStatus(who, deal, to, evidence)
      if (evidence.messageId) await this.checkMessage(who, deal.customerId, evidence.messageId)
      return [{ ...deal, status: to, statusAt: now }, event('status', userId, now, { from: deal.status, to, ...evidence })]
    })
  }

  setPaid(userId: string, spaceId: string, id: string, paid: boolean, note: string | null, seenAt: Date): Promise<{ deal: Deal; events: DealEvent[] }> {
    return this.change(userId, spaceId, id, seenAt, async ({ who }, deal, now) => {
      need(who, 'confirm')
      if (paid && deal.status !== 'agreed' && deal.status !== 'delivered') throw new AppError('conflict', 'Only what was agreed can be paid.')
      return [{ ...deal, paidAt: paid ? now : null }, event(paid ? 'paid' : 'unpaid', userId, now, { note })]
    })
  }

  async followUps(userId: string, spaceId: string): Promise<FollowUp[]> {
    const { who, company } = await this.companies.enter(userId, spaceId)
    const now = this.clock()
    const [pulse, deals] = await Promise.all([
      this.customers.pulse(who, now),
      this.repository.list(who, { statuses: ['quoted', 'agreed', 'delivered'], paid: false, limit: MOST }),
    ])
    return followUpsOf({ ...pulse, deals }, company.settings, now)
  }

  /** `from` and `to` are days of the company, both included. */
  async report(userId: string, spaceId: string, from: string, to: string): Promise<Report> {
    const { who, company } = await this.companies.enter(userId, spaceId)
    need(who, 'reports')
    const start = (day: string) => instantAt(day, 0, company.settings.timeZone)
    const dayAfter = new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
    const during = { from: start(from), to: start(dayAfter) }
    const [created, sold, toCollect] = await Promise.all([
      this.repository.list(who, { createdIn: during, limit: MOST }),
      this.repository.list(who, { soldIn: during, limit: MOST }),
      this.repository.list(who, { statuses: ['agreed', 'delivered'], paid: false, limit: MOST }),
    ])
    return reportOf({ created, sold, toCollect })
  }

  private async change(
    userId: string, spaceId: string, id: string, seenAt: Date, decide: (at: AtWork, deal: Deal, now: Date) => Promise<[Deal, DealEvent]>,
  ): Promise<{ deal: Deal; events: DealEvent[] }> {
    const at = await this.companies.enter(userId, spaceId)
    const { deal } = await this.show(at.who, id)
    if (deal.updatedAt.getTime() !== seenAt.getTime()) throw changedElsewhere()
    const now = after(seenAt, this.clock())
    const [changed, happened] = await decide(at, deal, now)
    if (!(await this.repository.save(at.who, { ...changed, updatedAt: now }, seenAt, happened))) throw changedElsewhere()
    return this.show(at.who, id)
  }

  private async show(who: Employee, id: string): Promise<{ deal: Deal; events: DealEvent[] }> {
    const deal = await this.repository.get(who, id)
    if (!deal) throw new AppError('not_found', "We couldn't find that order.")
    return { deal, events: await this.repository.events(who, id) }
  }

  private async check({ company, who }: AtWork, { lines, details }: DealInput): Promise<void> {
    const wanted = lines.flatMap(({ productId }) => productId ?? [])
    if (wanted.length) {
      const known = new Set((await this.catalogue.products(who.spaceId)).map(({ id }) => id))
      if (!wanted.every((id) => known.has(id))) throw new AppError('invalid_input', 'Choose products of this company.')
    }
    if (!Object.keys(details).every((name) => company.settings.fields.includes(name))) throw new AppError('invalid_input', "This company doesn't write that down.")
  }

  private async checkMessage(who: Employee, customerId: string, messageId: string): Promise<void> {
    const message = await this.customers.message(who, customerId, messageId)
    // What an employee says doesn't prove what the customer wants.
    if (!message?.fromCustomer) throw new AppError('invalid_input', 'Choose a message of this customer.')
  }
}

const changedElsewhere = () => new AppError('conflict', 'It changed on another device. Open it again.')

const event = (kind: DealEvent['kind'], by: string, at: Date, more: Partial<DealEvent> = {}): DealEvent => ({
  id: randomUUID(), kind, by, at, from: null, to: null, note: null, messageId: null, ...more,
})
