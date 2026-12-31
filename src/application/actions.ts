import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import { type Action, fingerprintOf, type Proposal, requestHash } from '../domain/action.ts'
import { AppError } from '../domain/errors.ts'
import type { ActionRepository, Clock, Job } from './ports.ts'
import type { Entered, Spaces } from './spaces.ts'

export const CLOSE_ACTION = 'close_action'
/** To say yes, and to try again what could not be done. */
const LIVES = 10 * 60_000
/** Longer than any of them takes. After it, whoever was doing it is gone. */
const CLAIM = 30_000
const WAIT = { times: 50, ms: 100 }

/** Something that can be written, and how. */
export interface Writer<Input extends z.ZodType = z.ZodType> {
  name: string
  input: Input
  /** Looks and writes nothing. It refuses what can't be done. With `ask`, the person has to say yes first. */
  prepare(place: Entered, input: z.output<Input>): Promise<{ version: Date | null; ask: Proposal | null }>
  /** Returns the id of the memory. Doing it twice for the same action has to be the same as once. Permissions are checked here again. */
  write(place: Entered, input: z.output<Input>, action: Pick<Action, 'id' | 'version'>): Promise<string>
}

export interface Request {
  key: string
  origin: string
}

/**
 * What an AI asks to write. It is written down before it is done, so that asking twice for the
 * same does it once, and what has a risk waits for the person. The AI can't say yes for them:
 * `confirm` is not a tool.
 */
export class Actions {
  private readonly writers = new Map<string, Writer>()
  private accepted: (action: Action) => Promise<void> = async () => {}

  constructor(
    private readonly repository: ActionRepository,
    private readonly spaces: Pick<Spaces, 'enter'>,
    private readonly clock: Clock = () => new Date(),
  ) {}

  add(writer: Writer): void {
    this.writers.set(writer.name, writer)
  }

  /** To know what the person said yes to, once it is done. */
  whenAccepted(listener: (action: Action) => Promise<void>): void {
    this.accepted = listener
  }

  async request(place: Entered, tool: string, args: unknown, { key, origin }: Request): Promise<Action> {
    const writer = this.writers.get(tool)!
    const input = writer.input.parse(args)
    const hash = requestHash(tool, input)
    const before = await this.repository.findByKey(place.userId, key)
    if (before) return this.repeat(place, before, hash)

    const { version, ask } = await writer.prepare(place, input)
    const now = this.clock()
    const action: Action = {
      id: randomUUID(), userId: place.userId, spaceId: place.spaceId, tool, key, origin, requestHash: hash, args, proposal: ask, version,
      status: ask ? 'proposed' : 'accepted', needsConfirmation: ask !== null, error: null, memoryId: null,
      createdAt: now, expiresAt: new Date(now.getTime() + LIVES), confirmedAt: null, finishedAt: null,
    }
    const close = { kind: CLOSE_ACTION, key: action.id, payload: {}, userId: action.userId, runAt: new Date(action.expiresAt.getTime() + LIVES) }
    if (!(await this.repository.add(action, close))) {
      return this.repeat(place, (await this.repository.findByKey(place.userId, key))!, hash)
    }
    return ask ? action : this.perform(place, action)
  }

  /** The person says yes to what they saw. */
  async confirm(userId: string, id: string, fingerprint: string): Promise<Action> {
    const action = await this.get(userId, id)
    // They may have left since then.
    const place = await this.spaces.enter(userId, action.spaceId)
    if (fingerprint !== fingerprintOf(action)) throw new AppError('conflict', 'This is not what you saw. Look at it again.')
    if (action.status === 'proposed' && (await this.repository.accept(id, this.clock()))) return this.perform(place, { ...action, status: 'accepted' })
    return this.settled(place, await this.get(userId, id))
  }

  async cancel(userId: string, id: string): Promise<Action> {
    await this.get(userId, id)
    await this.repository.finish(id, { status: 'cancelled' }, this.clock())
    const action = await this.get(userId, id)
    if (action.status === 'done' || action.status === 'accepted') throw new AppError('conflict', 'It was already done.')
    return action
  }

  async get(userId: string, id: string): Promise<Action> {
    const action = await this.repository.find(userId, id)
    if (!action) throw new AppError('not_found', "We couldn't find that action.")
    return this.now(action)
  }

  /** The newest first. */
  async list(userId: string, limit: number): Promise<Action[]> {
    return (await this.repository.list(userId, limit)).map((action) => this.now(action))
  }

  /** Nobody can go on with it any more, so its words go. */
  readonly close = async ({ key }: Job): Promise<void> => {
    if (!(await this.repository.close(key, this.clock()))) throw new Error('It is being done')
  }

  private now(action: Action): Action {
    return action.status === 'proposed' && action.expiresAt <= this.clock() ? { ...action, status: 'expired', args: null, proposal: null } : action
  }

  private async repeat(place: Entered, action: Action, hash: string): Promise<Action> {
    if (action.requestHash !== hash || action.spaceId !== place.spaceId) {
      throw new AppError('conflict', 'That key was used to ask for something else. Use a new one.')
    }
    return this.settled(place, this.now(action))
  }

  /** How it ended, or its end if someone left it halfway. */
  private async settled(place: Entered, action: Action): Promise<Action> {
    switch (action.status) {
      case 'accepted':
        return this.perform(place, action)
      case 'cancelled':
        throw new AppError('cancelled', "The person said no. Don't ask again unless they want to.")
      case 'expired':
        throw new AppError('expired', 'It waited too long. Ask for it again.')
      case 'failed':
        throw new AppError('conflict', `It could not be done: ${action.error}. Ask for it again.`)
      default:
        return action
    }
  }

  private async perform(place: Entered, { id, userId }: Action): Promise<Action> {
    for (let i = 0; i < WAIT.times; i++) {
      const now = this.clock()
      const action = await this.repository.claim(id, now, new Date(now.getTime() + CLAIM))
      if (action) return this.write(place, action)
      const { status } = await this.get(userId, id)
      if (status !== 'accepted') return this.settled(place, await this.get(userId, id))
      // Someone else is doing it.
      await new Promise((resolve) => setTimeout(resolve, WAIT.ms))
    }
    throw new AppError('conflict', 'It is still being done. Ask with the same key in a moment.')
  }

  private async write(place: Entered, action: Action): Promise<Action> {
    const { id, userId } = action
    const writer = this.writers.get(action.tool)
    try {
      if (!writer) throw new AppError('invalid_input', 'That tool no longer exists.')
      const memoryId = await writer.write(place, writer.input.parse(action.args), action)
      await this.repository.finish(id, { status: 'done', memoryId }, this.clock())
    } catch (error) {
      // What is not known may be all right in a moment: with the same key, it goes on from here.
      if (!(error instanceof AppError)) {
        await this.repository.release(id).catch(() => {})
        throw error
      }
      await this.repository.finish(id, { status: 'failed', error: error.code }, this.clock())
      throw error
    }
    const done = await this.get(userId, id)
    if (done.needsConfirmation) await this.accepted(done)
    return done
  }
}
