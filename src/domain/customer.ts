import type { Delivery } from './channel.ts'

export interface Product {
  id: string
  name: string
  /** Null when it is different each time. */
  unitPrice: string | null
  currency: string
  /** Null while it is sold. */
  archivedAt: Date | null
  updatedAt: Date
}

/** Someone who buys. They have no account, and are never a member. */
export interface Customer {
  id: string
  name: string
  phone: string | null
  email: string | null
  note: string | null
  /** The employee who looks after them. */
  responsibleId: string | null
  createdAt: Date
  updatedAt: Date
  lastMessageAt: Date | null
}

export interface CustomerMessage {
  id: string
  customerId: string
  /** Who said it: the customer, or someone of the company. */
  fromCustomer: boolean
  text: string
  at: Date
  channel: string
  /** The employee who wrote it down. Null if it came by itself. */
  recordedBy: string | null
  /** Of what was sent by a channel. */
  delivery: Delivery | null
  /** What the customer could press. */
  buttons: string[]
}
