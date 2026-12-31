import { AppError } from '../../domain/errors.ts'
import type { Action } from '../../domain/action.ts'
import type { Actions, Request } from '../actions.ts'
import { errorType } from '../intents.ts'
import type { Logger } from '../ports.ts'
import type { Members } from '../members.ts'
import type { Memories } from '../memories.ts'
import type { Entered, Spaces } from '../spaces.ts'
import { authorsIn, reference } from './reference.ts'
import { actionOutput, describe, type Tool, type ToolDescription } from './tool.ts'

/** Who asks and in which space, from their session. */
export interface Principal {
  userId: string
  /** Without it, the personal one. */
  spaceId?: string | undefined
}

/** `code` never changes. The ones of `AppError`, `unknown_tool`, `timeout` and `internal_error`. */
export interface ToolError {
  code: string
  message: string
  fields?: Record<string, string>
}

export type ToolResult = { output: Record<string, unknown>; error?: undefined } | { output?: undefined; error: ToolError }

/** The only way to use a tool, whoever asks: what it gets and gives, and who can, are checked here each time. */
export class Toolbox {
  private readonly tools: ReadonlyMap<string, Tool>
  readonly descriptions: readonly ToolDescription[]

  constructor(
    tools: readonly Tool[],
    private readonly spaces: Pick<Spaces, 'enter'>,
    private readonly actions: Pick<Actions, 'add' | 'request'>,
    private readonly memories: Pick<Memories, 'get'>,
    private readonly members: Pick<Members, 'see'>,
    private readonly logger: Logger,
    private readonly timeoutMs = 15_000,
  ) {
    this.tools = new Map(tools.map((tool) => [tool.name, tool]))
    if (this.tools.size !== tools.length) throw new Error('Two tools have the same name.')
    this.descriptions = tools.map(describe)
    for (const tool of tools) if (tool.access === 'write') this.actions.add(tool)
  }

  /**
   * It does not throw. One that writes needs a `request`: with the same key it is the same
   * request, so it can be called again when nobody knows how it went.
   */
  async call({ userId, spaceId }: Principal, name: string, args: unknown, request?: Request): Promise<ToolResult> {
    const tool = this.tools.get(name)
    if (!tool) return failed('unknown_tool', 'There is no tool with that name.')
    const started = performance.now()
    const result = await this.run(tool, { userId, spaceId }, args, request)
    // Never the arguments nor what it answers: they are words of people.
    this.logger.info({ tool: name, ms: Math.round(performance.now() - started), error: result.error?.code }, 'Tool used')
    return result
  }

  /** For those that write: when nobody knows if it was done, it asks again with the same key, that says it and doesn't do it twice. */
  async write(principal: Principal, name: string, args: unknown, request: Request): Promise<ToolResult> {
    const result = await this.call(principal, name, args, request)
    const isUnknown = result.error?.code === 'timeout' || result.error?.code === 'internal_error'
    return isUnknown ? this.call(principal, name, args, request) : result
  }

  private async run(tool: Tool, { userId, spaceId }: Principal, args: unknown, request?: Request): Promise<ToolResult> {
    const input = tool.input.safeParse(args ?? {})
    if (!input.success) {
      const fields = input.error.issues.slice(0, 10).map(({ path, message }) => [path.join('.'), message])
      return failed('invalid_input', 'Check the arguments.', Object.fromEntries(fields))
    }
    if (tool.access === 'write' && !request?.key) return failed('invalid_input', 'Check the arguments.', { requestKey: 'It needs one.' })
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<ToolResult>((resolve) => {
      timer = setTimeout(() => resolve(failed('timeout', 'It took too long. Try again.')), this.timeoutMs)
    })
    const work = async (): Promise<ToolResult> => {
      try {
        // Each time: whoever left the space a moment ago is not in it.
        const place = await this.spaces.enter(userId, spaceId)
        const output =
          tool.access === 'read'
            ? tool.output.parse(await tool.run(place, input.data))
            : actionOutput.parse(await this.show(place, await this.actions.request(place, tool.name, args, request!)))
        return { output: output as Record<string, unknown> }
      } catch (error) {
        if (error instanceof AppError) return failed(error.code, error.message, error.fields)
        this.logger.error({ tool: tool.name, error: errorType(error) }, 'A tool failed')
        return failed('internal_error', 'Something went wrong. Try again.')
      }
    }
    try {
      // One that writes goes on: with the same key, the next call says how it ended.
      return await Promise.race([work(), timeout])
    } finally {
      clearTimeout(timer)
    }
  }

  private async show(place: Entered, { id, status, memoryId, proposal, expiresAt }: Action): Promise<object> {
    if (status === 'proposed') return { status: 'needs_confirmation', actionId: id, memory: null, proposal, expiresAt: expiresAt.toISOString() }
    // They may have deleted it, or moved it, since then.
    const memory = await this.memories.get(place.userId, memoryId!).catch(() => null)
    const isHere = memory?.spaceId === place.spaceId
    return { status: 'done', actionId: id, memory: isHere ? reference(memory, await authorsIn(this.members, place)) : null, proposal: null, expiresAt: null }
  }
}

const failed = (code: string, message: string, fields?: Record<string, string>): ToolResult => ({ error: { code, message, ...(fields && { fields }) } })
