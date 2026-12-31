import { need } from '../domain/company.ts'
import type { Customer, CustomerMessage } from '../domain/customer.ts'
import { openUntil, problemWith, type SendProblem } from '../domain/channel-limits.ts'
import { type Delivery, deliveryAfter } from '../domain/channel.ts'
import { AppError } from '../domain/errors.ts'
import type { OrderRead } from '../domain/order-reader.ts'
import type { AtWork } from './companies.ts'
import type { Customers } from './customers.ts'
import type { Flags } from './flags.ts'
import type { Clock, CustomerChannel, CustomerRepository } from './ports.ts'
import type { Proposal, ReplyProposer } from './reply-proposer.ts'

const SHOWN = 100

export interface CustomerConversation {
  /** The oldest first. */
  messages: CustomerMessage[]
  /** Null if they never wrote. In the past if it is late. */
  openUntil: Date | null
}

const problems: Record<SendProblem, AppError> = {
  window_closed: new AppError('expired', 'More than 24 hours have passed since they wrote. Wait for them to write.'),
  too_long: new AppError('invalid_input', 'It is too long.', { text: 'It is too long for this channel.' }),
  too_many_buttons: new AppError('invalid_input', 'There are too many buttons.', { buttons: 'There are too many.' }),
  wrong_button: new AppError('invalid_input', 'Check the buttons.', { buttons: 'Each one needs a short text of its own.' }),
}

/**
 * What a customer and the company write to each other by a channel. Another channel is
 * another adapter of `CustomerChannel`, and nothing here changes. Only a person of the company
 * sends anything: what is proposed is never sent by itself.
 */
export class CustomerChat {
  constructor(
    private readonly customers: Pick<Customers, 'get' | 'orderIn'>,
    private readonly repository: CustomerRepository,
    private readonly channel: CustomerChannel,
    private readonly proposer: ReplyProposer,
    private readonly flags: Pick<Flags, 'isOn'>,
    private readonly clock: Clock = () => new Date(),
  ) {}

  get limits() {
    return this.channel.limits
  }

  async see(userId: string, spaceId: string, customerId: string): Promise<CustomerConversation> {
    const { at } = await this.enter(userId, spaceId, customerId)
    return this.conversation(at, customerId)
  }

  /**
   * Something that they wrote. Channels repeat what they already told, and tell it late or in
   * another order: the same id is kept once, and each one has its place by when it was written.
   */
  async receive(userId: string, spaceId: string, customerId: string, { id, text, at: written }: { id: string; text: string; at?: Date | undefined }): Promise<{ message: CustomerMessage; isRepeated: boolean; order: OrderRead | null }> {
    const { at } = await this.enter(userId, spaceId, customerId, 'sell')
    const now = this.clock()
    const message: CustomerMessage = { ...this.message(customerId, id, text, userId), fromCustomer: true, at: written && written < now ? written : now }
    const isNew = await this.repository.addMessage(at.who, message)
    const saved = await this.saved(at, customerId, id)
    return { message: saved, isRepeated: !isNew, order: await this.customers.orderIn(userId, spaceId, customerId, id) }
  }

  /** The same id is sent once. */
  async reply(userId: string, spaceId: string, customerId: string, { id, text, buttons }: { id: string; text: string; buttons: string[] }): Promise<CustomerMessage> {
    const { at, customer } = await this.enter(userId, spaceId, customerId, 'sell')
    if (await this.repository.message(at.who, customerId, id)) return this.saved(at, customerId, id)
    const now = this.clock()
    const problem = problemWith({ text, buttons }, await this.repository.lastReceived(at.who, customerId, this.channel.name), now, this.channel.limits)
    if (problem) throw problems[problem]
    const isNew = await this.repository.addMessage(at.who, { ...this.message(customerId, id, text, userId), fromCustomer: false, at: now, buttons })
    // Whoever kept it first sends it.
    if (isNew) await this.repository.setDelivery(id, null, await this.channel.send(customer, { id, text, buttons }).catch(() => 'failed' as const))
    return this.saved(at, customerId, id)
  }

  /** What the channel says of one that was sent. It never goes back. */
  async heard(userId: string, spaceId: string, customerId: string, messageId: string, heard: Delivery): Promise<CustomerMessage> {
    const { at } = await this.enter(userId, spaceId, customerId, 'sell')
    const message = await this.saved(at, customerId, messageId)
    if (message.fromCustomer) throw new AppError('invalid_input', 'That one was not sent.')
    const known = message.delivery ?? 'sent'
    await this.repository.setDelivery(messageId, message.delivery, deliveryAfter(known, heard))
    return this.saved(at, customerId, messageId)
  }

  /** What to answer, for a person to read, change and send. */
  async propose(userId: string, spaceId: string, customerId: string, language: 'es' | 'en'): Promise<Proposal> {
    const { at, customer } = await this.enter(userId, spaceId, customerId, 'sell')
    const { messages } = await this.conversation(at, customerId)
    const last = messages.at(-1)
    if (!last?.fromCustomer) throw new AppError('conflict', 'There is nothing to answer.')
    const order = await this.customers.orderIn(userId, spaceId, customerId, last.id)
    return this.proposer.propose(at, customer, messages, order, language, this.channel.limits)
  }

  /** What was tried is not left among what was really said. */
  async clear(userId: string, spaceId: string, customerId: string): Promise<void> {
    const { at } = await this.enter(userId, spaceId, customerId, 'sell')
    await this.repository.clearMessages(at.who, customerId, this.channel.name)
  }

  private async enter(userId: string, spaceId: string, customerId: string, needs?: 'sell'): Promise<{ at: AtWork; customer: Customer }> {
    if (!(await this.flags.isOn('companySimulator'))) throw new AppError('feature_off', 'This is not available right now.')
    const found = await this.customers.get(userId, spaceId, customerId)
    if (needs) need(found.at.who, needs)
    return found
  }

  private async conversation({ who }: AtWork, customerId: string): Promise<CustomerConversation> {
    const [messages, last] = await Promise.all([
      this.repository.messages(who, customerId, undefined, SHOWN, this.channel.name), this.repository.lastReceived(who, customerId, this.channel.name),
    ])
    return { messages: messages.toReversed(), openUntil: openUntil(last, this.channel.limits) }
  }

  private message(customerId: string, id: string, text: string, userId: string) {
    return { id, customerId, text, channel: this.channel.name, recordedBy: userId, delivery: null, buttons: [] }
  }

  private async saved({ who }: AtWork, customerId: string, id: string): Promise<CustomerMessage> {
    const message = await this.repository.message(who, customerId, id)
    if (!message || message.channel !== this.channel.name) throw new AppError('not_found', "We couldn't find that message.")
    return message
  }
}
