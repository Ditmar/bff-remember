import type { Employee } from './company.ts'
import { need } from './company.ts'
import { AppError } from './errors.ts'
import { add, multiply } from './money.ts'

/**
 * `request`: the customer asked for it. `quoted`: they were told how much.
 * `agreed`: they said yes, and it is an order. `lost`: it will not be.
 */
export const dealStatuses = ['request', 'quoted', 'agreed', 'delivered', 'lost'] as const
export type DealStatus = (typeof dealStatuses)[number]

export interface DealLine {
  /** Null for something that is not in the list of products. */
  productId: string | null
  description: string
  /** As "50" or "2.5". */
  quantity: string
  /** Null until it is known. */
  unitPrice: string | null
}

export interface DealInput {
  lines: DealLine[]
  currency: string
  /** Days as 2027-01-08, where the company is. */
  deliveryOn: string | null
  paymentOn: string | null
  note: string | null
  /** What the trade writes down: see CompanySettings. */
  details: Record<string, string>
}

export interface Deal extends DealInput {
  id: string
  customerId: string
  customerName: string
  status: DealStatus
  /** Who looks after the customer. */
  responsibleId: string | null
  /** What the customer wrote that started it. */
  messageId: string | null
  createdBy: string | null
  createdAt: Date
  updatedAt: Date
  /** Since when it is as it is. */
  statusAt: Date
  paidAt: Date | null
}

export interface DealEvent {
  id: string
  /** `created` and the ones of the money don't change the status. */
  kind: 'created' | 'status' | 'edited' | 'paid' | 'unpaid'
  from: DealStatus | null
  to: DealStatus | null
  by: string | null
  at: Date
  /** What shows it: who said it and how. */
  note: string | null
  /** The message of the customer that says it. */
  messageId: string | null
}

/** What proves that the customer said yes. */
export interface Evidence {
  note: string | null
  messageId: string | null
}

const next: Record<DealStatus, DealStatus[]> = {
  request: ['quoted', 'agreed', 'lost'],
  quoted: ['request', 'agreed', 'lost'],
  // Going back is to put right a mistake: it stays in the history.
  agreed: ['delivered', 'quoted', 'lost'],
  delivered: ['agreed'],
  lost: ['request'],
}
export const nextStatuses = (status: DealStatus): DealStatus[] => next[status]
export const isOpen = (status: DealStatus): boolean => status === 'request' || status === 'quoted' || status === 'agreed'

/** Null while some price is missing: a part of the total is not the total. */
export function totalOf(lines: DealLine[]): string | null {
  const amounts = lines.map(lineTotal)
  return lines.length > 0 && amounts.every((amount) => amount !== null) ? add(amounts) : null
}

export const lineTotal = ({ quantity, unitPrice }: DealLine): string | null => (unitPrice === null ? null : multiply(quantity, unitPrice))

/** Refuses what can't be. */
export function checkStatus(employee: Employee, deal: Deal, to: DealStatus, { note, messageId }: Evidence): void {
  need(employee, to === 'agreed' || to === 'delivered' || deal.status === 'agreed' || deal.status === 'delivered' ? 'confirm' : 'sell')
  if (!next[deal.status].includes(to)) throw new AppError('conflict', "It can't go there from where it is.")
  if (to === 'quoted' && totalOf(deal.lines) === null) throw new AppError('invalid_input', 'Write the price of everything first.', { lines: 'A price is missing.' })
  if (to === 'agreed' && deal.status !== 'delivered' && !note && !messageId) {
    throw new AppError('invalid_input', 'Say how the customer confirmed it.', { note: 'Write how they confirmed it, or choose their message.' })
  }
}

/** What was agreed is not changed: it goes back to a quote first, and that is written down. */
export function checkEditable({ status }: Deal): void {
  if (status !== 'request' && status !== 'quoted') throw new AppError('conflict', 'It is already agreed. Take it back to a quote to change it.')
}
