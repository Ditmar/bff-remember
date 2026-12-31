import { z } from 'zod'
import { mondayFirst } from '../../domain/repeat.ts'
import type { Writer } from '../actions.ts'
import type { Entered } from '../spaces.ts'
import { referenceOutput } from './reference.ts'

interface Described<Input extends z.ZodType> {
  /** Never changes: whoever uses it knows it by its name. */
  name: string
  title: string
  /** For the AI: what it does, when to use it and what it does not know. */
  description: string
  /** Strict objects: an argument that is not here is refused. */
  input: Input
}

/** One that only looks. Whoever is in the space can use it, because each query only finds what they can see. */
export interface ReadTool<Input extends z.ZodType = z.ZodType, Output extends z.ZodType = z.ZodType> extends Described<Input> {
  access: 'read'
  /** What is not here never gets out. */
  output: Output
  /** `place`: who asks and where. They come from the session, never from the arguments. */
  run(place: Entered, input: z.output<Input>): Promise<z.input<Output>>
}

/** One that writes. It is done by `Actions`: once for each key, and asking the person first if it says so. */
export interface WriteTool<Input extends z.ZodType = z.ZodType> extends Described<Input>, Writer<Input> {
  access: 'write'
  /** It can take the place of something that is there. */
  replaces: boolean
}

/**
 * Something that an AI can ask for, in words of Recuerda. The agent of the app and
 * the MCP server offer the same ones, and none of them is known here.
 */
export type Tool = ReadTool | WriteTool

/** Keeps the types of the schemas in `run`. */
export const readTool = <Input extends z.ZodType, Output extends z.ZodType>(definition: Omit<ReadTool<Input, Output>, 'access'>): Tool =>
  ({ ...definition, access: 'read' }) as unknown as Tool

const content = z.object({
  text: z.string(), person: z.string().nullable(), place: z.string().nullable(), item: z.string().nullable(),
  task: z.object({ dueAt: z.string().nullable(), hasTime: z.boolean(), repeat: z.object({ days: z.array(z.enum(mondayFirst)), until: z.string() }).optional() }).nullable(),
  checklist: z.array(z.string()), visibility: z.enum(['space', 'selected', 'private']),
})

/** What the person is asked. */
export const proposalOutput = z.object({
  why: z.array(z.enum(['shared', 'replaces'])).describe('`shared`: others will see it. `replaces`: something that is there goes'),
  before: content.nullable().describe('null: it is new'),
  after: content,
})

/** The same for all that write. */
export const actionOutput = z.object({
  status: z.enum(['done', 'needs_confirmation']).describe('`needs_confirmation`: nothing was written yet, and only the person can say yes'),
  actionId: z.string(),
  memory: referenceOutput.nullable().describe('As it is now. null if it waits, or if they no longer have it'),
  proposal: proposalOutput.nullable(),
  expiresAt: z.string().nullable().describe('Until when they can say yes'),
})

/** What an AI needs to know to use it: its schemas are JSON Schema. */
export interface ToolDescription {
  name: string
  title: string
  description: string
  access: Tool['access']
  replaces: boolean
  input: Record<string, unknown>
  output: Record<string, unknown>
}

export const describe = (tool: Tool): ToolDescription => ({
  name: tool.name, title: tool.title, description: tool.description, access: tool.access,
  replaces: tool.access === 'write' && tool.replaces,
  input: z.toJSONSchema(tool.input, { io: 'input' }) as Record<string, unknown>,
  output: z.toJSONSchema(tool.access === 'write' ? actionOutput : tool.output) as Record<string, unknown>,
})
