import type { Fact, FactSource, NewFact } from '../domain/fact.ts'
import type { Classification } from '../domain/intents/classify.ts'
import type { Language } from '../domain/language.ts'
import type { Alias, LoanNote } from '../domain/loans.ts'
import type { Memory, MemorySource } from '../domain/memory.ts'
import type { Action } from '../domain/permissions.ts'
import type { Photo } from '../domain/photo.ts'
import type { Space } from '../domain/space.ts'

/*
 * Ports: what the application needs from the outside. Switching database,
 * embeddings or identity provider means writing another adapter.
 */

export interface Page<T> {
  items: T[]
  next: string | null
  total: number
}

export interface MemoryFilter {
  status: 'all' | 'pending'
  limit: number
  cursor?: string | undefined
  /** To-dos whose date is in [dueFrom, dueTo), done or not: what there is on a day. Sorted by date. */
  dueFrom?: Date | undefined
  dueTo?: Date | undefined
  /** Any memory whose date is in [dateFrom, dateTo): the one of its to-do or, if it has none, the one it mentions. Sorted by it. */
  dateFrom?: Date | undefined
  dateTo?: Date | undefined
  /** The same detail, without minding capitals: "carlos" finds "Carlos", not "Carlos Pérez". */
  person?: string | undefined
  place?: string | undefined
  item?: string | undefined
}

/** Which memories to look among. Together, all of them have to be met. */
export type SearchFilter = Pick<MemoryFilter, 'dateFrom' | 'dateTo' | 'person' | 'place' | 'item'> & {
  status?: MemoryFilter['status'] | undefined
}

/** Someone in one of their spaces. */
export interface Place {
  userId: string
  spaceId: string
}

export interface NewJob {
  kind: string
  /** The same work has the same key, and is never there twice. */
  key: string
  /** Ids. Never the words of people. */
  payload: Record<string, string | number | null>
  /** For whom it works. */
  userId: string | null
  runAt: Date
}

export interface Job extends Omit<NewJob, 'runAt'> {
  id: string
  version: number
  /** Counts this one. */
  attempts: number
}

export interface JobQueue {
  add(jobs: NewJob[]): Promise<void>
  /** Nobody else takes them until `claimedUntil`. */
  claim(kinds: string[], limit: number, now: Date, claimedUntil: Date): Promise<Job[]>
  done(job: Job): Promise<void>
  retryLater(job: Job, error: string, runAt: Date): Promise<void>
  /** It is not tried again. */
  fail(job: Job, error: string, now: Date): Promise<void>
}

export interface FactRepository {
  /**
   * Puts these in the place of those read before in the same source and not yet
   * confirmed. False, without writing, if the memory changed since `revision`.
   */
  replaceRead(memoryId: string, revision: number, source: Pick<FactSource, 'type' | 'id'>, facts: NewFact[]): Promise<boolean>
  /** `right`: what it should say, if it was wrong. False if it isn't there or the person can't edit the memory. */
  resolve(
    userId: string,
    memoryId: string,
    id: string,
    status: 'confirmed' | 'rejected',
    right?: Pick<Fact, 'value' | 'data'>,
  ): Promise<boolean>
}

/** In a space, what the person can see. */
export interface LoanRepository {
  notes(place: Place): Promise<LoanNote[]>
  /** The names in the person of any memory. */
  people(place: Place): Promise<string[]>
  aliases(place: Place): Promise<(Alias & { id: string })[]>
  /** If the alias was there, it changes. */
  setAlias(place: Place, id: string, alias: Alias): Promise<Alias & { id: string }>
  removeAlias(userId: string, id: string): Promise<void>
}

export interface AiMessage {
  role: 'user'
  text: string
}

/** What is asked to an AI, in words of Recuerda. Each adapter translates it for its own. */
export interface AiRequest {
  instructions: string
  messages: AiMessage[]
  /** The answer is JSON with this JSON Schema. */
  output?: { name: string; schema: object }
  maxOutputTokens: number
  timeoutMs: number
}

export interface AiUsage {
  /** With the cached ones. */
  inputTokens: number
  cachedTokens: number
  outputTokens: number
}

export interface AiReply {
  text: string
  usage: AiUsage
}

/** In USD per million tokens. */
export interface AiPrice {
  input: number
  cached: number
  output: number
}

/** One adapter for each AI. It throws `AiError`, never with words of people. */
export interface AiProvider {
  readonly model: string
  readonly price: AiPrice
  reply(request: AiRequest): Promise<AiReply>
}

export interface AiCallRepository {
  /** Keeps `cost` aside. Null, without writing, if with it what was spent since then goes over the budget. */
  start(
    call: { purpose: string; userId: string | null; model: string; cost: number; at: Date },
    budget: number,
    since: Date,
  ): Promise<string | null>
  finish(id: string, result: { status: 'done' | 'failed'; usage: AiUsage | null; cost: number; durationMs: number }): Promise<void>
}

/** What changes in a memory, besides its own columns. */
export interface Changed {
  /** What the person does: the database checks again that they can. */
  action: Action
  /** Invalidates the stored vector. */
  content: boolean
  /** Replaces the items. */
  checklist: boolean
  /** Replaces the people it is shared with. */
  audience: boolean
}

export interface SpaceRepository {
  /** The personal one first. */
  list(userId: string): Promise<Space[]>
  /** Null if the person is not in it. */
  find(userId: string, spaceId: string): Promise<Space | null>
  /** Whether all of them are in it. */
  areMembers(spaceId: string, userIds: string[]): Promise<boolean>
}

/**
 * Every method takes who asks, and checks in the same query that they can see the
 * memory and do that with it: having been able to a moment ago is not enough.
 */
export interface MemoryRepository {
  /** Returns false, without writing, if the id already exists or its author can't save in the space. The jobs are written with it. */
  create(memory: Memory, jobs?: NewJob[]): Promise<boolean>
  get(userId: string, id: string): Promise<Memory | null>
  /** The one that the person already saved from that message. */
  findBySource(userId: string, source: MemorySource): Promise<Memory | null>
  list(place: Place, filter: MemoryFilter): Promise<Page<Memory>>
  /**
   * Saves only if nobody changed it since `readAt` (its `updatedAt` when read);
   * otherwise returns false. The jobs are written with it.
   */
  save(userId: string, memory: Memory, readAt: Date, changed: Changed, jobs?: NewJob[]): Promise<boolean>
  /** Atomic. Does nothing if the item isn't there or is already so; otherwise the memory counts as changed. */
  setItemCompleted(userId: string, id: string, itemId: string, completed: boolean, now: Date): Promise<void>
  delete(userId: string, id: string): Promise<boolean>
  /** Best match first. */
  searchByMeaning(
    place: Place,
    query: { vector: number[]; model: string; minSimilarity: number; minShareOfBest: number; limit: number; filter?: SearchFilter },
  ): Promise<Memory[]>
  /**
   * Best match first. `also` says which memories count without having every word
   * of the question: those that can't be found by meaning yet, or, when nothing
   * can, those that have the most words.
   */
  searchByKeywords(place: Place, query: string, options: { also: 'notIndexed' | 'closest'; limit: number; filter?: SearchFilter }): Promise<Memory[]>
}

export interface IndexJob {
  id: string
  revision: number
  attempts: number
  content: string
}

export interface IndexQueue {
  /** Claims memories without a vector from the current model; nobody else takes them until `claimedUntil`. */
  claim(model: string, limit: number, now: Date, claimedUntil: Date): Promise<IndexJob[]>
  /** Ignored if the memory changed after it was claimed. */
  complete(job: IndexJob, vector: number[], model: string): Promise<void>
  retryLater(job: IndexJob, nextAttempt: Date): Promise<void>
}

export interface EmbeddingGenerator {
  readonly model: string
  /** Lowest similarity (0 to 1) accepted as a result. Depends on the model. */
  readonly minSimilarity: number
  /** A result also needs this share (0 to 1) of the similarity of the best one. 0: it is not compared with it. */
  readonly minShareOfBest: number
  generate(texts: string[], kind: 'document' | 'query'): Promise<number[][]>
}

export interface IntentClassifier {
  /** Changes with anything that can change a result. */
  readonly version: string
  /** Abstains, with `intent: null`, in a language it doesn't know or without one. */
  classify(text: string, language: Language | null): Promise<Classification>
}

export interface PhoneNumbers {
  /**
   * The number as +59175732654. Null if it isn't valid in that region or, when it
   * starts with "+", in any. A region it doesn't know is the same as none.
   */
  toE164(phone: string, region: string | undefined): string | null
}

export interface User {
  id: string
  email: string
}

export interface Identity extends User {
  sessionId: string
}

export interface IdentityProvider {
  identify(accessToken: string): Promise<Identity | null>
}

export interface StoredCode {
  id: string
  email: string
  hash: string
  /** Who asked for it (a hash of the IP). */
  requester: string
  expiresAt: Date
  createdAt: Date
}

export interface CodeLimits {
  /** Wait between two codes for the same requester, in milliseconds. */
  cooldown: number
  perRequesterAndHour: number
  perEmailAndHour: number
}

export interface NewSession {
  accessHash: string
  accessExpiresAt: Date
  refreshHash: string
  expiresAt: Date
}

export interface IdentityRepository {
  /** Returns false, without saving, if it goes over a limit. Safe with simultaneous requests. */
  saveCode(code: StoredCode, limits: CodeLimits): Promise<boolean>
  deleteCode(id: string): Promise<void>
  /** Atomically adds an attempt to the code, if it is still valid, and returns it. */
  attemptCode(id: string, now: Date, maxAttempts: number): Promise<{ email: string; hash: string } | null>
  /** Returns false if someone already used it. */
  useCode(id: string, now: Date): Promise<boolean>
  /**
   * The account of someone who proved that the email is theirs. The first time,
   * it closes the sessions opened without proof: they may be somebody else's.
   */
  ensureVerifiedUser(email: string, now: Date): Promise<User>
  /** The account of an email that nobody has proved to own, or null if someone has. */
  ensureUnverifiedUser(email: string): Promise<User | null>
  /** Whether some organization with more people would be left without an owner. */
  isLastOwner(id: string): Promise<boolean>
  deleteUser(id: string): Promise<void>
  createSession(userId: string, session: NewSession): Promise<void>
  /**
   * Replaces the tokens if `refreshHash` is the current one. If it is the
   * previous one, opens another session when it was rotated after `graceSince`,
   * and otherwise ends the session: someone may have stolen the token.
   */
  rotateSession(refreshHash: string, session: NewSession, now: Date, graceSince: Date): Promise<User | null>
  findSession(accessHash: string, now: Date): Promise<Identity | null>
  deleteSession(id: string): Promise<void>
}

export interface PhotoRepository {
  /** `isVisible`: whether that person can see its memory. */
  find(userId: string, id: string): Promise<{ photo: Photo; isVisible: boolean } | null>
  /** How many photos the memory has, or null if that person can't see it. */
  count(userId: string, memoryId: string): Promise<number | null>
  /** Safe with simultaneous requests: never goes over `max`. */
  add(userId: string, photo: Photo, max: number): Promise<'added' | 'taken' | 'full' | 'missing'>
  delete(userId: string, memoryId: string, id: string): Promise<boolean>
}

export interface PhotoDeletionQueue {
  queue(key: string): Promise<void>
  /** Nobody else takes them until `claimedUntil`. `attempts` counts this one. */
  claim(limit: number, now: Date, claimedUntil: Date): Promise<{ key: string; attempts: number }[]>
  done(key: string): Promise<void>
  retryLater(key: string, nextAttempt: Date): Promise<void>
}

/** Where the files of the photos are. Nobody can read them without a URL from `url`. */
export interface PhotoStorage {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>
  /** Deleting one that is not there is not an error. */
  delete(key: string): Promise<void>
  /** A URL to see it without signing in, valid for at least an hour from `now`. */
  url(key: string, now: Date): Promise<string>
}

export interface FlagRepository {
  /** Only the flags that are not in their default value. */
  changed(): Promise<ReadonlyMap<string, boolean>>
  set(key: string, enabled: boolean, now: Date): Promise<void>
  reset(key: string): Promise<void>
}

export interface EmailSender {
  sendCode(email: string, code: string, minutes: number): Promise<void>
}

export type Clock = () => Date

export interface Logger {
  info(data: object, message: string): void
  error(data: object, message: string): void
}
