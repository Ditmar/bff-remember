/** By where they talk. Each one has its own conversation. */
export type Channel = 'app'

export interface ChatMessage {
  id: string
  author: 'person' | 'assistant'
  text: string
  at: Date
  /** Of the assistant: the message that it answers. */
  replyTo: string | null
  /** What it said is no longer theirs to see. `text` is empty. */
  isErased: boolean
}

/** A memory that was looked at to say a message. */
export interface ChatReference {
  memoryId: string
  /** When the memory last changed, at that moment. */
  version: Date
  /** The message tells what it says, or may do. */
  isShown: boolean
}

export interface ContextLimits {
  messages: number
  /** After it, nobody is still talking about the same. */
  minutes: number
}

export interface Context {
  history: { from: ChatMessage['author']; text: string }[]
  /** What they were talking about, the latest first. To be read again: they are no more than ids. */
  about: string[]
}

const MOST_ABOUT = 5
/** Of each message. The words that matter to follow a conversation are few. */
const MOST_TEXT = 500

/**
 * What goes with a new message. `messages`: the latest, the oldest first. `versions`: of the
 * memories that the person can see now. What was said of one that changed, or that they can't
 * see any more, is left out: only its id stays, if it is still there, so that it is read again.
 */
export function contextOf(messages: (ChatMessage & { references: ChatReference[] })[], versions: ReadonlyMap<string, Date>, { messages: most, minutes }: ContextLimits, now: Date): Context {
  const recent = messages.filter(({ at }) => at.getTime() > now.getTime() - minutes * 60_000).slice(-most)
  const isCurrent = ({ isErased, references }: (typeof messages)[number]) =>
    !isErased && references.every(({ memoryId, version }) => versions.get(memoryId)?.getTime() === version.getTime())
  const about = recent.toReversed().flatMap(({ references }) =>
    references
      .filter(({ memoryId, isShown }) => isShown && versions.has(memoryId))
      .sort((a, b) => b.version.getTime() - a.version.getTime())
      .map(({ memoryId }) => memoryId))
  return {
    history: recent.filter(isCurrent).map(({ author, text }) => ({ from: author, text: text.slice(0, MOST_TEXT) })),
    about: [...new Set(about)].slice(0, MOST_ABOUT),
  }
}
