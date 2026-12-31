import { type AssistantLanguage, type Period, type Route, routeOf } from '../../domain/assistant/route.ts'
import { showDate, words } from '../../domain/assistant/words.ts'
import { shiftDay, weekdayOf } from '../../domain/days.ts'
import { AppError } from '../../domain/errors.ts'
import type { MentionedDate } from '../../domain/memory.ts'
import { instantAt, localTime } from '../../domain/zones.ts'
import type { Flags } from '../flags.ts'
import type { Clock } from '../ports.ts'
import type { Principal, Toolbox } from '../tools/toolbox.ts'
import type { Agent, Outcome, Stop, Task, Written } from './agent.ts'

export interface Message {
  /** Made by whoever sends it. The same one never writes twice. */
  id: string
  principal: Principal
  text: string
  language: AssistantLanguage
  /** Of the phone, such as America/La_Paz. */
  timeZone: string
  /** The date that the phone read in the text. */
  mentioned?: MentionedDate | null | undefined
  history?: Task['history']
  /** The memories that they were talking about, as they are now. */
  about?: Task['about']
}

export interface Reply {
  text: string
  /** `confirm`: something waits for them to accept it. `unavailable`: it could not be understood or done now. */
  kind: 'answer' | 'not_found' | 'question' | 'done' | 'confirm' | 'refused' | 'unavailable'
  /** What it comes from. */
  sources: { memoryId: string; text: string }[]
  /** Everything that was looked at to answer. */
  seen: string[]
  /** What was really written or proposed, whatever the text says. */
  written: Written[]
  route: 'direct' | 'agent' | 'fallback'
  stopped: Stop | 'no_ai' | null
  steps: number
  toolCalls: string[]
  cost: number
}

/** To compare them. `hybrid`: what is clear, directly, and the rest with the AI. */
export type Mode = 'hybrid' | 'direct' | 'agent'

interface Found {
  memoryId: string
  text: string
  task: { dueAt: string | null; hasTime: boolean } | null
}

const nothing = { sources: [], seen: [], written: [], route: 'direct' as const, stopped: null, steps: 0, toolCalls: [], cost: 0 }

/** Answers the messages of a person. What the rules understand is done with the tools and costs nothing; for the rest there is an AI. */
export class Assistant {
  constructor(
    private readonly toolbox: Pick<Toolbox, 'call' | 'write'>,
    private readonly agent: Agent | null,
    private readonly flags: Pick<Flags, 'isOn'>,
    private readonly clock: Clock = () => new Date(),
  ) {}

  async answer(message: Message, mode: Mode = 'hybrid'): Promise<Reply> {
    if (!(await this.flags.isOn('agent'))) throw new AppError('feature_off', 'This is not available right now.')
    const { text, language, mentioned = null, history = [], about = [] } = message
    const route = routeOf(text, language, { mentioned, isReply: history.at(-1)?.from === 'assistant' && history.at(-1)!.text.trim().endsWith('?'), isFirst: !history.length })
    if (mode !== 'agent') {
      const reply = await this.direct(message, route, mode === 'direct')
      if (reply) return reply
    }
    if (mode === 'direct') return this.fallback(message, null, null)
    if (!this.agent) return this.fallback(message, null, 'no_ai')

    const now = this.clock()
    const local = localTime(now, message.timeZone)
    const outcome = await this.agent.run({ id: message.id, principal: message.principal, text, language, now: local, timeZone: message.timeZone, weekday: weekdayOf(local.slice(0, 10)), history, about })
    const { answer, stopped, written, seen, steps, toolCalls, cost } = outcome
    if (!answer) return this.fallback(message, outcome, stopped)
    const isWaiting = written.some(({ status }) => status === 'needs_confirmation')
    return {
      text: answer.text, kind: isWaiting ? 'confirm' : answer.kind, sources: answer.sources.map((memoryId) => ({ memoryId, text: seen.get(memoryId)! })),
      seen: [...seen.keys()], written, route: 'agent', stopped: null, steps, toolCalls, cost,
    }
  }

  /** Null if it is not clear enough. `isLast`: there is nobody else to ask. */
  private async direct(message: Message, route: Route, isLast: boolean): Promise<Reply | null> {
    const { text, language, timeZone } = message
    switch (route.to) {
      case 'save':
        return this.write(message, 'save_memory', { text, language, ...(route.checklist && { checklist: route.checklist }), ...(route.person && { person: route.person }) })
      case 'remind':
        return this.write(message, 'create_reminder', { text, language, due: { at: localTime(route.due.at, timeZone), hasTime: route.due.hasTime } })
      case 'pending':
        return this.pending(message, route.period)
      case 'search': {
        const found = await this.search(message)
        // With several, or none, someone has to think which one answers.
        return found && (isLast || found.length === 1) ? this.show(message, found) : null
      }
      case 'chat':
        return { ...nothing, text: words[language][route.about], kind: 'answer' }
      case 'ask':
        return { ...nothing, text: words[language].ask, kind: 'question' }
      default:
        return null
    }
  }

  private async write({ id, principal, language, timeZone }: Message, tool: string, args: object): Promise<Reply> {
    const say = words[language]
    const { output, error } = await this.toolbox.write(principal, tool, args, { key: `agent:${id}:direct`, origin: 'agent' })
    if (error) return { ...nothing, text: say.failed, kind: 'refused', toolCalls: [tool] }
    const { actionId, status, memory } = output as { actionId: string; status: Written['status']; memory: Found | null }
    const written = [{ tool, actionId, status, memoryId: memory?.memoryId ?? null }]
    if (status === 'needs_confirmation') return { ...nothing, text: say.waits, kind: 'confirm', written, toolCalls: [tool] }
    const due = memory?.task?.dueAt
    const text = tool === 'create_reminder' && due ? say.reminder(showDate(new Date(due), memory!.task!.hasTime, language, timeZone)) : say.saved
    return { ...nothing, text, kind: 'done', written, toolCalls: [tool] }
  }

  private async pending({ principal, language, timeZone }: Message, period: Period): Promise<Reply> {
    const now = this.clock()
    const today = localTime(now, timeZone).slice(0, 10)
    const start = (days: number) => localTime(instantAt(shiftDay(today, { days }).date, 0, timeZone), timeZone)
    const range = {
      today: { from: start(0), to: start(1) }, tomorrow: { from: start(1), to: start(2) }, week: { from: start(0), to: start(7) },
      overdue: { to: localTime(now, timeZone) }, any: {},
    }[period]
    const say = words[language]
    const { output, error } = await this.toolbox.call(principal, 'get_pending_tasks', range)
    if (error) return { ...nothing, text: say.unavailable, kind: 'unavailable', toolCalls: ['get_pending_tasks'] }
    const { tasks, total } = output as { tasks: Found[]; total: number }
    if (!tasks.length) return { ...nothing, text: say.nothingPending[period], kind: 'answer', toolCalls: ['get_pending_tasks'] }
    const lines = tasks.map((task) => `• ${task.text} (${whenOf(task, language, timeZone) ?? say.noDate})`)
    if (total > tasks.length) lines.push(say.more(total - tasks.length))
    return { ...nothing, text: [say.pending[period], ...lines].join('\n'), kind: 'answer', sources: tasks.map(sourceOf), seen: tasks.map(({ memoryId }) => memoryId), toolCalls: ['get_pending_tasks'] }
  }

  private async search({ principal, text }: Message, limit = 4): Promise<Found[] | null> {
    const { output } = await this.toolbox.call(principal, 'search_memories', { query: text.slice(0, 300), limit })
    return output ? (output as { results: Found[] }).results : null
  }

  private show({ language, timeZone }: Message, found: Found[]): Reply {
    const say = words[language]
    const toolCalls = ['search_memories']
    if (!found.length) return { ...nothing, text: say.nothingFound, kind: 'not_found', toolCalls }
    const lines = found.map((one) => {
      const when = whenOf(one, language, timeZone)
      return `• ${one.text}${when ? ` (${when})` : ''}`
    })
    return { ...nothing, text: [say.found, ...lines].join('\n'), kind: 'answer', sources: found.map(sourceOf), seen: found.map(({ memoryId }) => memoryId), toolCalls }
  }

  /** Without the AI: what was written if there is something, and what can be found if it is a question. It never writes. */
  private async fallback(message: Message, outcome: Outcome | null, stopped: Stop | 'no_ai' | null): Promise<Reply> {
    const say = words[message.language]
    const so = { seen: [...(outcome?.seen.keys() ?? [])], route: 'fallback' as const, stopped, steps: outcome?.steps ?? 0, cost: outcome?.cost ?? 0 }
    const { written = [], seen } = outcome ?? {}
    if (written.length) {
      const sources = written.flatMap(({ memoryId }) => (memoryId ? [{ memoryId, text: seen!.get(memoryId) ?? '' }] : []))
      const isWaiting = written.some(({ status }) => status === 'needs_confirmation')
      const text = [sources.length ? say.halfway : null, ...sources.map(({ text }) => `• ${text}`), isWaiting ? say.waits : null].filter(Boolean).join('\n')
      return { ...so, text, kind: isWaiting ? 'confirm' : 'done', sources, written, toolCalls: outcome!.toolCalls }
    }
    const found = /[?¿]/.test(message.text) ? await this.search(message) : null
    const toolCalls = [...(outcome?.toolCalls ?? []), ...(found ? ['search_memories'] : [])]
    return found?.length
      ? { ...this.show(message, found), ...so, seen: [...so.seen, ...found.map(({ memoryId }) => memoryId)], toolCalls }
      : { ...so, text: say.unavailable, kind: 'unavailable', sources: [], written: [], toolCalls }
  }
}

const whenOf = ({ task }: Found, language: AssistantLanguage, timeZone: string) => (task?.dueAt ? showDate(new Date(task.dueAt), task.hasTime, language, timeZone) : null)

const sourceOf = ({ memoryId, text }: Found) => ({ memoryId, text })
