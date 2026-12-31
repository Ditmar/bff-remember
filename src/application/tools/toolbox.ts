import { AppError } from '../../domain/errors.ts'
import { errorType } from '../intents.ts'
import type { Logger } from '../ports.ts'
import type { Spaces } from '../spaces.ts'
import { describe, type Tool, type ToolDescription } from './tool.ts'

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
    private readonly logger: Logger,
    private readonly timeoutMs = 15_000,
  ) {
    this.tools = new Map(tools.map((tool) => [tool.name, tool]))
    if (this.tools.size !== tools.length) throw new Error('Two tools have the same name.')
    this.descriptions = tools.map(describe)
  }

  /** It does not throw. */
  async call({ userId, spaceId }: Principal, name: string, args: unknown): Promise<ToolResult> {
    const tool = this.tools.get(name)
    if (!tool) return failed('unknown_tool', 'There is no tool with that name.')
    const started = performance.now()
    const result = await this.run(tool, { userId, spaceId }, args)
    // Never the arguments nor what it answers: they are words of people.
    this.logger.info({ tool: name, ms: Math.round(performance.now() - started), error: result.error?.code }, 'Tool used')
    return result
  }

  private async run(tool: Tool, { userId, spaceId }: Principal, args: unknown): Promise<ToolResult> {
    const input = tool.input.safeParse(args ?? {})
    if (!input.success) {
      const fields = input.error.issues.slice(0, 10).map(({ path, message }) => [path.join('.'), message])
      return failed('invalid_input', 'Check the arguments.', Object.fromEntries(fields))
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<ToolResult>((resolve) => {
      timer = setTimeout(() => resolve(failed('timeout', 'It took too long. Try again.')), this.timeoutMs)
    })
    const work = async (): Promise<ToolResult> => {
      try {
        // Each time: whoever left the space a moment ago is not in it.
        const place = await this.spaces.enter(userId, spaceId)
        return { output: tool.output.parse(await tool.run(place, input.data)) as Record<string, unknown> }
      } catch (error) {
        if (error instanceof AppError) return failed(error.code, error.message, error.fields)
        this.logger.error({ tool: tool.name, error: errorType(error) }, 'A tool failed')
        return failed('internal_error', 'Something went wrong. Try again.')
      }
    }
    try {
      return await Promise.race([work(), timeout])
    } finally {
      clearTimeout(timer)
    }
  }
}

const failed = (code: string, message: string, fields?: Record<string, string>): ToolResult => ({ error: { code, message, ...(fields && { fields }) } })
