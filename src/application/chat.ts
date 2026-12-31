import { randomUUID } from 'node:crypto'
import { words } from '../domain/assistant/words.ts'
import { type Channel, type Content, readButton } from '../domain/channel.ts'
import { AppError } from '../domain/errors.ts'
import type { Actions } from './actions.ts'
import type { Message } from './agent/assistant.ts'
import type { Conversations, Said, ShownMessage } from './conversations.ts'

/** What comes in, whatever the channel. Who it is has already been checked by its adapter. */
export interface Incoming extends Omit<Message, 'history' | 'about' | 'text'> {
  channel: Channel
  content: Content
}

/** The way in for the adapters of the channels. A new one calls this and needs nothing else. */
export class Chat {
  constructor(
    private readonly conversations: Conversations,
    private readonly actions: Pick<Actions, 'confirm' | 'cancel'>,
  ) {}

  async receive({ channel, content, ...message }: Incoming): Promise<Said> {
    switch (content.type) {
      case 'text':
        return this.conversations.say(channel, { ...message, text: content.text })
      case 'button':
        return this.press(message, content.button)
      default:
        return { status: 'answered', message: answer(message, words[message.language].cantOpen, 'refused') }
    }
  }

  list(...args: Parameters<Conversations['list']>): Promise<ShownMessage[]> {
    return this.conversations.list(...args)
  }

  clear(...args: Parameters<Conversations['clear']>): Promise<void> {
    return this.conversations.clear(...args)
  }

  /** Only the person can say yes: it comes from their session, and never from the AI. */
  private async press(message: Omit<Incoming, 'channel' | 'content'>, id: string): Promise<Said> {
    const { principal: { userId }, language } = message
    const say = words[language]
    const button = readButton(id)
    if (!button) throw new AppError('invalid_input', 'Check the data you sent.', { button: 'It is not one of those that were sent.' })
    try {
      if (button.choice === 'reject') {
        await this.actions.cancel(userId, button.actionId)
        return { status: 'answered', message: answer(message, say.rejected, 'done') }
      }
      await this.actions.confirm(userId, button.actionId, button.fingerprint)
      return { status: 'answered', message: answer(message, say.accepted, 'done') }
    } catch (error) {
      if (!(error instanceof AppError && error.code === 'expired')) throw error
      return { status: 'answered', message: answer(message, say.tooLate, 'refused') }
    }
  }
}

/** It is told and not kept: what matters is how the action was left. */
const answer = ({ id }: Pick<Message, 'id'>, text: string, kind: string): ShownMessage => ({
  id: randomUUID(), author: 'assistant', text, at: new Date(), replyTo: id, isErased: false, reply: { kind, sources: [], actions: [] },
})
