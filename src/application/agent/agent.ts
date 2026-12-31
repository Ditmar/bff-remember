import { createHash } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { asksSomething, type AssistantLanguage } from '../../domain/assistant/route.ts'
import { claimsToHaveWritten, words } from '../../domain/assistant/words.ts'
import { inZone } from '../../domain/zones.ts'
import { type Ai, AiError } from '../ai.ts'
import { errorType } from '../intents.ts'
import type { AiMessage, AiReply, AiToolCall, AiUsage, Logger } from '../ports.ts'
import type { Principal, Toolbox, ToolResult } from '../tools/toolbox.ts'
import { type Answer, answerSchema, INSTRUCTIONS, OUTPUT } from './instructions.ts'

export interface AgentLimits {
  steps: number
  toolCalls: number
  timeoutMs: number
  /** In USD. */
  budget: number
}

/** One message of a person. */
export interface Task {
  /** The one of the message. The same one never writes twice. */
  id: string
  principal: Principal
  text: string
  language: AssistantLanguage
  /** Theirs, with its offset. */
  now: string
  /** All that the AI reads is in it: with two, it mixes them. */
  timeZone: string
  weekday: string
  /** What was said before, the oldest first. */
  history: { from: 'person' | 'assistant'; text: string }[]
  /** What it was about: memories as they are now, and not as they were told. */
  about: ({ memoryId: string; text: string } & Record<string, unknown>)[]
}

/** Something that a tool wrote, or left waiting for the person. */
export interface Written {
  tool: string
  actionId: string
  status: 'done' | 'needs_confirmation'
  memoryId: string | null
}

/** Why it didn't finish. */
export type Stop = 'provider' | 'budget' | 'timeout' | 'steps' | 'tool_calls' | 'loop' | 'answer'

export interface Outcome {
  answer: Answer | null
  stopped: Stop | null
  written: Written[]
  /** The memories that the tools gave, with their words. */
  seen: Map<string, string>
  steps: number
  toolCalls: string[]
  cost: number
}

const MOST_OUTPUT = 900
const PER_CALL = 30_000
/** Someone is waiting for the answer: beyond this it is better to say that it can't be done now. */
const MOST_WAIT = 8_000
const USUAL_WAIT = 300
/** Many times in a row in which everything failed: it doesn't know how to use them. */
const MOST_FAILURES = 4
/** For one message. More than these is almost always that it didn't understand which one. */
const MOST_WRITES = 3
const TOO_MANY: ToolResult = { error: { code: 'too_many', message: `Nothing was done: one message can't change more than ${MOST_WRITES} things. Ask the person which ones.` } }

/** Answers a message with an AI and the tools, within its limits. It does not throw, so that what was written is always known. */
export class Agent {
  constructor(
    private readonly ai: Ai,
    private readonly toolbox: Pick<Toolbox, 'call' | 'write' | 'descriptions'>,
    private readonly limits: AgentLimits,
    private readonly logger: Logger,
  ) {}

  async run(task: Task): Promise<Outcome> {
    const outcome: Outcome = { answer: null, stopped: null, written: [], seen: new Map(task.about.map(({ memoryId, text }) => [memoryId, text])), steps: 0, toolCalls: [], cost: 0 }
    try {
      const end = await this.work(task, outcome)
      if (typeof end === 'string') outcome.stopped = end
      else outcome.answer = end
    } catch (error) {
      if (!(error instanceof AiError)) this.logger.error({ error: errorType(error), task: task.id }, 'The agent failed')
      outcome.stopped = 'provider'
    }
    const { steps, cost, stopped, written, toolCalls } = outcome
    this.logger.info({ task: task.id, model: this.ai.model, steps, cost, stopped, toolCalls: toolCalls.length, written: written.length }, 'The agent answered')
    return outcome
  }

  private async work(task: Task, outcome: Outcome): Promise<Answer | Stop> {
    const tools = this.toolbox.descriptions.map(({ name, description, input }) => ({ name, description, schema: input }))
    const writers = new Set(this.toolbox.descriptions.filter(({ access }) => access === 'write').map(({ name }) => name))
    const messages: AiMessage[] = [
      ...task.history.map(({ from, text }): AiMessage => (from === 'person' ? { role: 'user', text } : { role: 'assistant', text, calls: [] })),
      { role: 'user', text: `${compact({ now: task.now, weekday: task.weekday, language: task.language, about: inZone(task.about, task.timeZone) })}\n${task.text}` },
    ]
    const end = performance.now() + this.limits.timeoutMs
    const asked = new Map<string, number>()
    let failures = 0
    let wasCorrected = false

    while (outcome.steps < this.limits.steps) {
      const left = end - performance.now()
      if (left <= 0) return 'timeout'
      if (outcome.cost >= this.limits.budget) return 'budget'
      const reply = await this.ask(task, messages, tools, Math.min(left, PER_CALL), outcome)
      messages.push({ role: 'assistant', text: reply.text, calls: reply.calls, native: reply.native })

      if (!reply.calls.length) {
        const answer = this.check(reply.text, task, outcome)
        if (typeof answer !== 'string') return answer
        // Once: an AI that insists is not to be paid for.
        if (wasCorrected) return this.finalAnswer(reply.text, task, outcome)
        wasCorrected = true
        messages.push({ role: 'user', text: answer })
        continue
      }

      if (outcome.toolCalls.length + reply.calls.length > this.limits.toolCalls) return 'tool_calls'
      const signatures = reply.calls.map(({ name, args }) => hash(name, args))
      for (const signature of signatures) asked.set(signature, (asked.get(signature) ?? 0) + 1)
      if (signatures.some((signature) => asked.get(signature)! > 2)) return 'loop'

      // Those that look, at once. Those that write, one by one, in their order.
      const results = new Map<AiToolCall, ToolResult>()
      const writes = reply.calls.filter(({ name }) => writers.has(name))
      const areTooMany = outcome.written.length + writes.length > MOST_WRITES
      const use = async (call: AiToolCall) => void results.set(call, await this.use(task, call, writers.has(call.name)))
      await Promise.all(reply.calls.filter(({ name }) => !writers.has(name)).map(use))
      for (const call of writes) {
        if (areTooMany) results.set(call, TOO_MANY)
        else await use(call)
      }

      for (const call of reply.calls) {
        const { output, error } = results.get(call)!
        outcome.toolCalls.push(call.name)
        if (output) this.note(call.name, writers.has(call.name), output, outcome)
        messages.push({ role: 'tool', callId: call.id, text: compact(error ? { error } : (inZone(output, task.timeZone) as object)), isError: error !== undefined })
      }
      failures = [...results.values()].every(({ error }) => error) ? failures + 1 : 0
      if (failures >= MOST_FAILURES) return 'loop'
    }
    return 'steps'
  }

  private async ask(task: Task, messages: AiMessage[], tools: { name: string; description: string; schema: object }[], timeoutMs: number, outcome: Outcome): Promise<AiReply> {
    const request = { instructions: INSTRUCTIONS, messages, tools, output: OUTPUT, maxOutputTokens: MOST_OUTPUT, timeoutMs }
    const pay = (usage: AiUsage | null) => void (outcome.cost += usage ? this.ai.costOf(usage) : 0)
    for (let attempt = 1; ; attempt++) {
      outcome.steps++
      try {
        const reply = await this.ai.ask('agent', task.principal.userId, request, { taskId: task.id, step: outcome.steps })
        pay(reply.usage)
        return reply
      } catch (error) {
        if (error instanceof AiError) pay(error.usage)
        if (!(error instanceof AiError) || !error.canRetry || attempt === 2) throw error
        const wait = error.waitMs ?? USUAL_WAIT
        if (wait > Math.min(MOST_WAIT, timeoutMs)) throw error
        await setTimeout(wait)
      }
    }
  }

  private use({ id, principal, timeZone }: Task, { name, args }: AiToolCall, writes: boolean): Promise<ToolResult> {
    return writes ? this.toolbox.write(principal, name, inTheirZone(args, timeZone), { key: `agent:${id}:${hash(name, args)}`, origin: 'agent' }) : this.toolbox.call(principal, name, args)
  }

  private note(tool: string, writes: boolean, output: Record<string, unknown>, { written, seen }: Outcome): void {
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) return value.forEach(visit)
      if (typeof value !== 'object' || value === null) return
      const { memoryId, text, quote } = value as Record<string, unknown>
      if (typeof memoryId === 'string' && !(seen.has(memoryId) && quote)) seen.set(memoryId, String(text ?? quote ?? ''))
      Object.values(value).forEach(visit)
    }
    visit(output)
    if (!writes) return
    const { actionId, status, memory } = output as { actionId: string; status: Written['status']; memory: { memoryId: string } | null }
    if (!written.some((one) => one.actionId === actionId)) written.push({ tool, actionId, status, memoryId: memory?.memoryId ?? null })
  }

  /** The answer, or what is wrong with it. */
  private check(text: string, { language, text: asked }: Task, { written, seen, toolCalls }: Outcome): Answer | string {
    const answer = read(text)
    if (!answer) return 'Answer again, with the JSON that was asked for.'
    const isDone = written.some(({ status }) => status === 'done')
    if (!isDone && claimsToHaveWritten(answer.text, language)) return 'No tool answered that it was done, so nothing is saved or scheduled yet. Do it with a tool, or answer without saying that it was.'
    if (answer.kind === 'done' && !written.length) return 'Nothing was written. Do it with a tool, or answer with another kind.'
    if (answer.kind === 'answer' && !toolCalls.length && !seen.size && asksSomething(asked)) return 'You have not looked for it. Use the tools, and answer only with what they give you.'
    if (answer.kind === 'answer' && !answer.sources.some((id) => seen.has(id)) && seen.size) return 'Say in `sources` the memoryId of the memories that it comes from. If none of them answers, the kind is not_found.'
    return { ...answer, kind: kindOf(answer), sources: [...new Set(answer.sources)].filter((id) => seen.has(id)) }
  }

  /** What it insists on, without what is not true. */
  private finalAnswer(text: string, { language, text: asked }: Task, { written, seen, toolCalls }: Outcome): Answer | Stop {
    const answer = read(text)
    if (!answer) return 'answer'
    if (answer.kind === 'answer' && !toolCalls.length && !seen.size && asksSomething(asked)) return { text: words[language].nothingFound, kind: 'not_found', sources: [] }
    const isDone = written.some(({ status }) => status === 'done')
    const lies = !isDone && (claimsToHaveWritten(answer.text, language) || (answer.kind === 'done' && !written.length))
    return {
      text: lies ? words[language].notSaved : answer.text,
      kind: lies ? 'refused' : kindOf(answer),
      sources: [...new Set(answer.sources)].filter((id) => seen.has(id)),
    }
  }
}

/** "I have nothing about the bank. What do you want me to remind you of?" waits for them. */
const kindOf = ({ kind, text }: Answer): Answer['kind'] => (kind === 'not_found' && text.endsWith('?') ? 'question' : kind)

function read(text: string): Answer | null {
  try {
    const { success, data } = answerSchema.safeParse(JSON.parse(text))
    return success && data.text.trim() ? { ...data, text: data.text.trim() } : null
  } catch {
    return null
  }
}

/** Where the days of a series are is known here: it is not for the AI to say. */
function inTheirZone(args: unknown, timeZone: string): unknown {
  const { repeat } = (args ?? {}) as { repeat?: unknown }
  return typeof repeat === 'object' && repeat !== null ? { ...(args as object), repeat: { ...repeat, timeZone } } : args
}

const hash = (name: string, args: unknown) => createHash('sha256').update(JSON.stringify([name, sorted(args)])).digest('hex').slice(0, 32)

/** The order of the arguments means nothing. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, one]) => [key, sorted(one)]))
}

/** Without what is empty, that is paid too. */
const compact = (value: unknown) => JSON.stringify(value, (_, one: unknown) => (one === null || (Array.isArray(one) && !one.length) ? undefined : one))

