import type { CustomerChannel } from '../../application/ports.ts'
import { WHATSAPP_LIMITS } from '../../domain/channel-limits.ts'

/** Only to try it: it has the limits of WhatsApp, and nothing leaves the server. */
export class SimulatedChannel implements CustomerChannel {
  readonly name = 'simulator'
  readonly limits = WHATSAPP_LIMITS

  async send(): Promise<'sent'> {
    return 'sent'
  }
}
