import type { PushMessage, PushResult, PushSender } from '../../application/ports.ts'

const API = 'https://exp.host/--/api/v2/push'
/** The most that it takes at once. */
const BATCH = 100
/** A phone that was off that long does not need it any more. */
const TTL_SECONDS = 2 * 60 * 60

interface Ticket {
  status: 'ok' | 'error'
  id?: string
  details?: { error?: string }
}

/** https://docs.expo.dev/push-notifications/sending-notifications, read on 2026-12-30. */
export class ExpoPush implements PushSender {
  constructor(private readonly accessToken: string | undefined) {}

  async send(messages: PushMessage[]): Promise<PushResult[]> {
    const results: PushResult[] = []
    for (let i = 0; i < messages.length; i += BATCH) {
      const some = messages.slice(i, i + BATCH)
      const tickets = await this.post<Ticket[]>('/send', some.map(({ token, id, title, body, data }) => ({
        to: token, title, body, data, sound: 'default', priority: 'high', channelId: 'reminders', ttl: TTL_SECONDS,
        // Sent twice, the second takes the place of the first: on iOS and on Android.
        collapseId: id, tag: id,
      }))).catch(() => null)
      results.push(...some.map((_, j) => resultOf(tickets?.[j])))
    }
    return results
  }

  async gone(tickets: string[]): Promise<string[]> {
    const receipts = await this.post<Record<string, Ticket>>('/getReceipts', { ids: tickets })
    return Object.entries(receipts).filter(([, receipt]) => receipt.details?.error === 'DeviceNotRegistered').map(([id]) => id)
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    const response = await fetch(`${API}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json', accept: 'application/json',
        ...(this.accessToken && { authorization: `Bearer ${this.accessToken}` }),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    })
    // Without the body: it repeats the tokens of the phones.
    if (!response.ok) throw new Error(`The push service responded ${response.status}`)
    return ((await response.json()) as { data: T }).data
  }
}

function resultOf(ticket: Ticket | undefined): PushResult {
  if (!ticket) return { problem: 'later' }
  if (ticket.status === 'ok' && ticket.id) return { ticket: ticket.id }
  if (ticket.details?.error === 'DeviceNotRegistered') return { problem: 'gone' }
  return { problem: ticket.details?.error === 'MessageRateExceeded' ? 'later' : 'refused' }
}
