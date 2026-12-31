import { z } from 'zod'
import type { Entered } from '../spaces.ts'

/**
 * Something that an AI can ask for, in words of Recuerda. The agent of the app and
 * the MCP server offer the same ones, and none of them is known here.
 */
export interface Tool<Input extends z.ZodType = z.ZodType, Output extends z.ZodType = z.ZodType> {
  /** Never changes: whoever uses it knows it by its name. */
  name: string
  title: string
  /** For the AI: what it does, when to use it and what it does not know. */
  description: string
  /** `read`: whoever is in the space, because each query only finds what they can see. */
  access: 'read'
  /** Strict objects: an argument that is not here is refused. */
  input: Input
  /** What is not here never gets out. */
  output: Output
  /** `place`: who asks and where. They come from the session, never from the arguments. */
  run(place: Entered, input: z.output<Input>): Promise<z.input<Output>>
}

/** Keeps the types of the schemas in `run`. */
export const tool = <Input extends z.ZodType, Output extends z.ZodType>(definition: Tool<Input, Output>): Tool =>
  definition as unknown as Tool

/** What an AI needs to know to use it: its schemas are JSON Schema. */
export interface ToolDescription {
  name: string
  title: string
  description: string
  access: Tool['access']
  input: Record<string, unknown>
  output: Record<string, unknown>
}

export const describe = ({ name, title, description, access, input, output }: Tool): ToolDescription => ({
  name, title, description, access,
  input: z.toJSONSchema(input, { io: 'input' }) as Record<string, unknown>,
  output: z.toJSONSchema(output) as Record<string, unknown>,
})
