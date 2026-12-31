import type { CompanySettings } from './company.ts'
import { type Deal, totalOf } from './deal.ts'
import { add } from './money.ts'
import { dayIn } from './zones.ts'

/** What needs someone's attention. It only says so: nothing is ever sent to the customer. */
export const followUpKinds = ['unanswered', 'delivery', 'payment', 'commitment', 'quote', 'silent'] as const
export interface FollowUp {
  kind: (typeof followUpKinds)[number]
  customerId: string
  customerName: string
  responsibleId: string | null
  dealId: string | null
  memoryId: string | null
  /** Since when it waits or, of a delivery or a payment, the day it is for. */
  at: Date
  /** The day has passed. */
  late: boolean
}

export interface CustomerPulse {
  id: string
  name: string
  responsibleId: string | null
  createdAt: Date
  lastMessage: { at: Date; fromCustomer: boolean } | null
}

export interface OverdueCommitment {
  memoryId: string
  customerId: string
  dueAt: Date
}

const HOUR = 3_600_000
const startOf = (day: string) => new Date(`${day}T00:00:00Z`)

/** `deals`: those that are open, or delivered and not paid. All of them, of what the person can see. */
export function followUpsOf(
  { customers, deals, commitments }: { customers: CustomerPulse[]; deals: Deal[]; commitments: OverdueCommitment[] },
  settings: CompanySettings,
  now: Date,
): FollowUp[] {
  const today = startOf(dayIn(now, settings.timeZone))
  const byId = new Map(customers.map((customer) => [customer.id, customer]))
  const waited = (since: Date, hours: number) => now.getTime() - since.getTime() >= hours * HOUR
  const found: FollowUp[] = []
  const push = (customer: CustomerPulse, kind: FollowUp['kind'], at: Date, more: Partial<FollowUp> = {}) =>
    found.push({ kind, customerId: customer.id, customerName: customer.name, responsibleId: customer.responsibleId, dealId: null, memoryId: null, at, late: false, ...more })

  for (const customer of customers) {
    const { lastMessage, createdAt } = customer
    if (lastMessage?.fromCustomer && waited(lastMessage.at, settings.unansweredHours)) push(customer, 'unanswered', lastMessage.at)
    const lastTime = lastMessage?.at ?? createdAt
    if (!lastMessage?.fromCustomer && waited(lastTime, settings.silentDays * 24)) push(customer, 'silent', lastTime)
  }
  for (const deal of deals) {
    const customer = byId.get(deal.customerId)
    if (!customer) continue
    const about = { dealId: deal.id }
    if (deal.status === 'quoted' && waited(deal.statusAt, settings.quoteDays * 24)) push(customer, 'quote', deal.statusAt, about)
    if (deal.status === 'agreed' && deal.deliveryOn) {
      const day = startOf(deal.deliveryOn)
      if (day.getTime() - today.getTime() <= settings.deliveryDays * 24 * HOUR) push(customer, 'delivery', day, { ...about, late: day < today })
    }
    if (!deal.paidAt && (deal.status === 'delivered' || deal.status === 'agreed')) {
      const day = deal.paymentOn && startOf(deal.paymentOn)
      // Without a day, it is expected on delivery.
      if (day ? day <= today : deal.status === 'delivered') push(customer, 'payment', day || deal.statusAt, { ...about, late: Boolean(day && day < today) })
    }
  }
  for (const { memoryId, customerId, dueAt } of commitments) {
    const customer = byId.get(customerId)
    if (customer) push(customer, 'commitment', dueAt, { memoryId, late: true })
  }
  const order = (kind: FollowUp['kind']) => followUpKinds.indexOf(kind)
  return found.sort((a, b) => Number(b.late) - Number(a.late) || order(a.kind) - order(b.kind) || a.at.getTime() - b.at.getTime())
}

export interface Report {
  /** How many are now in each status, of those created in those days. */
  created: Record<Deal['status'], number>
  /** Amounts of different currencies are never added. */
  sold: Sum[]
  toCollect: Sum[]
  bySeller: { userId: string | null; count: number; sold: Sum[] }[]
  byProduct: { description: string; count: number; sold: Sum[] }[]
}
export interface Sum {
  currency: string
  total: string
  count: number
}

/** `sold`: the deals that were agreed in those days and still are. */
export function reportOf({ created, sold, toCollect }: Record<'created' | 'sold' | 'toCollect', Deal[]>): Report {
  const counts = { request: 0, quoted: 0, agreed: 0, delivered: 0, lost: 0 }
  for (const { status } of created) counts[status] += 1
  const lines = sold.flatMap(({ lines, currency }) => lines.map((line) => ({ key: line.productId ?? line.description.toLowerCase(), description: line.description, lines: [line], currency })))
  const most = (a: { count: number }, b: { count: number }) => b.count - a.count
  return {
    created: counts,
    sold: sums(sold),
    toCollect: sums(toCollect),
    bySeller: [...Map.groupBy(sold, ({ responsibleId }) => responsibleId)].map(([userId, deals]) => ({ userId, count: deals.length, sold: sums(deals) })).sort(most),
    byProduct: [...Map.groupBy(lines, ({ key }) => key)]
      .map(([, all]) => ({ description: all[0]!.description, count: all.length, sold: sums(all) })).sort(most).slice(0, 20),
  }
}

function sums(deals: Pick<Deal, 'lines' | 'currency'>[]): Sum[] {
  return [...Map.groupBy(deals, ({ currency }) => currency)]
    .map(([currency, all]) => ({ currency, count: all.length, total: add(all.flatMap(({ lines }) => totalOf(lines) ?? [])) }))
    .sort((a, b) => (a.currency < b.currency ? -1 : 1))
}
