/** What a channel lets a company send to a customer. */
export interface ChannelLimits {
  /** After the customer last wrote. Outside of it nothing free can be sent. */
  windowHours: number
  text: number
  /** With buttons. */
  textWithButtons: number
  buttons: number
  buttonText: number
}

/**
 * Those of WhatsApp, read in the documentation of Meta on 2026-12-31:
 * - 24 hours since the customer writes or calls: messages/send-messages
 * - 4096 characters: messages/text-messages
 * - 3 buttons of 20 characters, all different, and 1024 of text with them: messages/interactive-reply-buttons-messages
 * In https://developers.facebook.com/docs/whatsapp/cloud-api/. After the window, templates that Meta approved can be sent: there are none here.
 */
export const WHATSAPP_LIMITS: ChannelLimits = { windowHours: 24, text: 4_096, textWithButtons: 1_024, buttons: 3, buttonText: 20 }

export type SendProblem = 'window_closed' | 'too_long' | 'too_many_buttons' | 'wrong_button'

/** Until when it can be answered. Null if the customer never wrote. */
export const openUntil = (lastReceived: Date | null, { windowHours }: ChannelLimits): Date | null =>
  lastReceived && new Date(lastReceived.getTime() + windowHours * 3_600_000)

/** Why it can't be sent, or null. */
export function problemWith({ text, buttons }: { text: string; buttons: string[] }, lastReceived: Date | null, now: Date, limits: ChannelLimits): SendProblem | null {
  const until = openUntil(lastReceived, limits)
  if (!until || until <= now) return 'window_closed'
  if (text.length > (buttons.length ? limits.textWithButtons : limits.text)) return 'too_long'
  if (buttons.length > limits.buttons) return 'too_many_buttons'
  if (new Set(buttons).size < buttons.length || buttons.some((button) => !button || button.length > limits.buttonText)) return 'wrong_button'
  return null
}
