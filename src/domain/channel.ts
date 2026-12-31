/*
 * What every channel has in common: the chat of the app today, others later. An adapter turns what
 * comes in its own format into `Incoming` and what goes out into its own; nothing behind it knows
 * which channel it is, except to keep each conversation apart.
 */

export type Channel = 'app'

export type Content =
  | { type: 'text'; text: string }
  /** One of the buttons that were sent, by its id. */
  | { type: 'button'; button: string }
  /** A file that the channel keeps. */
  | { type: 'audio' | 'photo' | 'document'; file: string; contentType: string; name: string | null }

export interface Button {
  /** Whoever presses it sends this back. */
  id: string
  choice: 'accept' | 'reject'
}

/** How far a message that was sent has got. A channel may tell them late, or in another order. */
export type Delivery = 'sent' | 'delivered' | 'read' | 'failed'
const order: Delivery[] = ['sent', 'delivered', 'read']

/** The state after hearing of another one: it never goes back, and what was read did not fail. */
export function deliveryAfter(known: Delivery, heard: Delivery): Delivery {
  if (known === 'failed' || heard === 'failed') return known === 'delivered' || known === 'read' ? known : 'failed'
  return order.indexOf(heard) > order.indexOf(known) ? heard : known
}

const PRESSED = /^(accept|reject):([0-9a-f-]{36}):([0-9a-f]{1,100})$/

/** The fingerprint goes in it: what is accepted is what was seen. */
export const buttonsOf = (actionId: string, fingerprint: string): Button[] =>
  (['accept', 'reject'] as const).map((choice) => ({ id: `${choice}:${actionId}:${fingerprint}`, choice }))

export function readButton(id: string): { choice: Button['choice']; actionId: string; fingerprint: string } | null {
  const [, choice, actionId, fingerprint] = PRESSED.exec(id) ?? []
  return choice ? { choice: choice as Button['choice'], actionId: actionId!, fingerprint: fingerprint! } : null
}
