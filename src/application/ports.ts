import type { ChannelLimits } from '../domain/channel-limits.ts'
import type { Channel, Delivery } from '../domain/channel.ts'
import type { ChatMessage, ChatReference } from '../domain/conversation.ts'
import type { Action as AskedAction } from '../domain/action.ts'
import type { AudioType, Document, DocumentType, Page as FilePage, Reading, ReadingProblem } from '../domain/document.ts'
import type { Company, CompanySettings, Department, Employee, PermissionTable } from '../domain/company.ts'
import type { Customer, CustomerMessage, Product } from '../domain/customer.ts'
import type { Deal, DealEvent, DealStatus } from '../domain/deal.ts'
import type { Fact, FactSource, NewFact } from '../domain/fact.ts'
import type { CustomerPulse, OverdueCommitment } from '../domain/follow-up.ts'
import type { Repeat } from '../domain/repeat.ts'
import type { Classification } from '../domain/intents/classify.ts'
import type { Language } from '../domain/language.ts'
import type { Alias, LoanNote } from '../domain/loans.ts'
import type { Memory, MemorySource } from '../domain/memory.ts'
import type { Group, GroupChange } from '../domain/member.ts'
import type { Action, Audience, SharedKind } from '../domain/permissions.ts'
import type { ImageType, Photo } from '../domain/photo.ts'
import type { Role, Space } from '../domain/space.ts'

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
  /** About this customer of the company. */
  customerId?: string | undefined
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
  /** One that a person says. Nothing is written if they can't edit the memory. */
  say(userId: string, memoryId: string, id: string, fact: Pick<Fact, 'kind' | 'value'>): Promise<void>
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

export interface AiFile {
  bytes: Uint8Array
  contentType: 'application/pdf' | ImageType
  /** To know what it can cost. */
  pages: number
}

/** Something that the AI can ask for. It is never done by it: `calls` say what it wants. */
export interface AiTool {
  name: string
  description: string
  /** JSON Schema. */
  schema: object
}

export interface AiToolCall {
  id: string
  name: string
  /** Null if what it wrote is not JSON. */
  args: unknown
}

export type AiMessage =
  | { role: 'user'; text: string; files?: AiFile[] }
  /** What it answered before. `native`: as `AiReply` gave it, for its adapter. */
  | { role: 'assistant'; text: string; calls: AiToolCall[]; native?: unknown; files?: undefined }
  /** What came out of one of its calls. All of them go right after the message that has them. */
  | { role: 'tool'; callId: string; text: string; isError: boolean; files?: undefined }

/** What is asked to an AI, in words of Recuerda. Each adapter translates it for its own. */
export interface AiRequest {
  instructions: string
  messages: AiMessage[]
  /** The answer is JSON with this JSON Schema. */
  output?: { name: string; schema: object }
  tools?: AiTool[]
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
  /** Empty if it only asks for tools. */
  text: string
  calls: AiToolCall[]
  /** What only its adapter understands, and has to come back as it was. */
  native?: unknown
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
  /** What it can write, and is paid, besides `maxOutputTokens`. */
  readonly thinkingTokens?: number
  reply(request: AiRequest): Promise<AiReply>
}

/** Speech to text. The same rules as `AiProvider`. */
export interface Transcriber {
  readonly model: string
  /** In USD. */
  readonly pricePerMinute: number
  transcribe(bytes: Uint8Array, contentType: AudioType, timeoutMs: number): Promise<string>
}

export interface AiCallRepository {
  /** Keeps `cost` aside. Null, without writing, if with it what was spent since then goes over the budget. */
  start(
    call: { purpose: string; userId: string | null; model: string; cost: number; at: Date; taskId?: string | undefined; step?: number | undefined },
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

export interface ReceivedInvitation {
  id: string
  spaceId: string
  kind: SharedKind
  spaceName: string
  role: Role
  /** Their name there or, without one, their email. Null if they are gone. */
  invitedBy: string | null
  expiresAt: Date
}

export interface MemberRepository {
  /** Whether someone proved to own the email of that account. */
  isVerified(userId: string): Promise<boolean>
  /** False, without writing, if the id is taken. */
  create(space: { id: string; kind: SharedKind; name: string }, owner: { userId: string; name: string | null }, now: Date): Promise<boolean>
  group(spaceId: string, now: Date): Promise<Group>
  received(email: string, now: Date): Promise<ReceivedInvitation[]>
  /**
   * Nobody else changes that space between what `decide` gets and what it answers. If it
   * throws, nothing is written. With `remove`, the notes that nobody else would see
   * go to the personal space of who wrote them.
   */
  change(spaceId: string, now: Date, decide: (group: Group) => GroupChange[]): Promise<void>
}

/**
 * Every method takes who asks, and checks in the same query that they can see the
 * memory and do that with it: having been able to a moment ago is not enough.
 */
export interface MemoryRepository {
  /** Returns false, without writing, if the id already exists or its author can't save in the space. The jobs are written with it. */
  create(memory: Memory, jobs?: NewJob[]): Promise<boolean>
  get(userId: string, id: string): Promise<Memory | null>
  /** Those that have an item, a document or something known of a thing, the newest first. */
  aboutThings(place: Place): Promise<Memory[]>
  /** To another space of who wrote it, where they can write. False if it changed since `readAt` or they can't. */
  move(userId: string, id: string, to: { spaceId: string; audience: Audience }, readAt: Date, now: Date): Promise<boolean>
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
  add(userId: string, photo: Photo, max: number, jobs?: NewJob[]): Promise<'added' | 'taken' | 'full' | 'missing'>
  delete(userId: string, memoryId: string, id: string): Promise<boolean>
}

/** The same as with photos. The jobs are written with it, and then it is waiting to be read. */
export interface ActionRepository {
  /** False, without writing, if the person already used the key. The job is written with it. */
  add(action: AskedAction, close: NewJob): Promise<boolean>
  find(userId: string, id: string): Promise<AskedAction | null>
  findByKey(userId: string, key: string): Promise<AskedAction | null>
  /** The newest first. */
  list(userId: string, limit: number): Promise<AskedAction[]>
  /** Only if it still waits for the person. True for one of those who try. */
  accept(id: string, now: Date): Promise<boolean>
  /** One that is accepted and nobody is doing. */
  claim(id: string, now: Date, claimedUntil: Date): Promise<AskedAction | null>
  /** Someone else can do it now. */
  release(id: string): Promise<void>
  /** Writes how it ended and forgets its words. It cancels what waits, and ends what is accepted. Otherwise, nothing. */
  finish(id: string, end: { status: 'done'; memoryId: string } | { status: 'failed'; error: string } | { status: 'cancelled' }, now: Date): Promise<void>
  /** The same for one that nobody finished. False if it is being done. */
  close(id: string, now: Date): Promise<boolean>
}

/** How a message was answered. Ids and codes: never words. */
export interface ReplyDetails {
  kind: string
  route: string
  stopped: string | null
  sources: string[]
  written: { tool: string; actionId: string; status: 'done' | 'needs_confirmation'; memoryId: string | null }[]
}

export type StoredMessage = ChatMessage & { reply: ReplyDetails | null; references: ChatReference[] }

/** A memory of a conversation, as it is now. */
export interface Looked {
  version: Date
  text: string
  /** While it is still to be done. */
  due: { at: Date; hasTime: boolean; /** Only of a series. */ repeat?: Pick<Repeat, 'days' | 'until'> } | null
}

export interface ConversationRepository {
  /** The one of that person in that space and channel. */
  open(place: Place, channel: Channel, now: Date): Promise<string>
  find(place: Place, channel: Channel): Promise<string | null>
  /**
   * Writes the message of a person, or takes it again if nobody ended answering it.
   * `taken`: that id is of another message. The job is written with it.
   */
  claim(conversationId: string, message: Pick<ChatMessage, 'id' | 'text' | 'at'>, claimedUntil: Date, forget: NewJob): Promise<'claimed' | 'busy' | 'answered' | 'taken'>
  /** Someone can try to answer it again. */
  release(messageId: string): Promise<void>
  /** The latest before `before`, the oldest first. */
  latest(conversationId: string, limit: number, before?: Date): Promise<StoredMessage[]>
  replyTo(messageId: string): Promise<StoredMessage | null>
  /** With what the message of the person tells, if something was saved from it. False if it is no longer there. */
  answer(messageId: string, reply: Pick<StoredMessage, 'id' | 'text' | 'at' | 'reply' | 'references'>, told: ChatReference[]): Promise<boolean>
  /** Of those memories, the ones that the person can see there, as they are now. */
  look(place: Place, memoryIds: string[]): Promise<Map<string, Looked>>
  /** The person said yes to something that a message offered: now it tells of that memory. */
  link(userId: string, actionId: string, memoryId: string): Promise<void>
  /** What is older than that. */
  forget(conversationId: string, before: Date): Promise<void>
  clear(place: Place, channel: Channel): Promise<void>
}

export interface FileMatch {
  memoryId: string
  fileId: string
  kind: 'photo' | 'document' | 'audio'
  name: string | null
  page: number | null
  /** The part of the page that has the words. */
  quote: string
}

export interface DocumentRepository {
  /** The pages with at least half of the words, the best first. Only those of memories that the person can see there. */
  search(place: Place, query: string, limit: number): Promise<FileMatch[]>
  find(userId: string, id: string): Promise<{ document: Document; isVisible: boolean } | null>
  count(userId: string, memoryId: string): Promise<number | null>
  add(userId: string, document: Document, max: number, jobs: NewJob[]): Promise<'added' | 'taken' | 'full' | 'missing'>
  delete(userId: string, memoryId: string, id: string): Promise<boolean>
}

/** What is known of reading each file. It goes with the file. */
export interface ReadingRepository {
  readingOf(fileId: string): Promise<(Reading & { text: FilePage[] | null; version: string | null }) | null>
  /** Nothing if the file is gone. */
  saveReading(fileId: string, change: { status?: Reading['status']; reason?: ReadingProblem | null; text?: FilePage[]; version?: string }): Promise<void>
  askAgain(memoryId: string, fileId: string, job: NewJob): Promise<void>
}

/** A file that can't be read, and never will. */
export class FileProblem extends Error {
  override readonly name = 'FileProblem'
  constructor(readonly problem: ReadingProblem) {
    super(problem)
  }
}

export interface FileInspector {
  /** Opens it safely. `pages`: the text of each one of a PDF, empty if it is a picture. Throws `FileProblem`. */
  inspect(bytes: Uint8Array, contentType: DocumentType): Promise<{ pages: string[] | null; seconds: number | null }>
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
  get(key: string): Promise<Uint8Array>
  /** Deleting one that is not there is not an error. */
  delete(key: string): Promise<void>
  /** A URL to see it without signing in, valid for at least an hour from `now`. */
  url(key: string, now: Date): Promise<string>
}

export interface Device {
  /** The one that the push service gave to the app in that phone. */
  token: string
  platform: 'ios' | 'android'
  timeZone: string
  language: 'es' | 'en'
  /** The person wants to read the memory without opening the phone. Then its words go through the push service. */
  showsContent: boolean
}

export interface DeviceRepository {
  /** One for each session. A phone that was of another session is only of this one. */
  save(userId: string, sessionId: string, device: Device, now: Date): Promise<void>
  remove(sessionId: string): Promise<void>
}

export interface NotificationRepository {
  /** What is to be done around now in shared spaces, for each person who can see it, has to know and has a phone. */
  due(now: Date): Promise<{ memoryId: string; userId: string; dueAt: Date; hasTime: boolean; repeat: Repeat | null; timeZone: string }[]>
  /** Each household or personal space where something says that there is a warranty, for each person with a phone who can see it. */
  withWarranties(now: Date): Promise<(Place & { timeZone: string })[]>
  /** Those that were already there are left out. Each new one has its job. Returns how many are new. */
  add(notifications: { userId: string; memoryId: string; kind: string; key: string }[], jobKind: string, now: Date): Promise<number>
  find(id: string): Promise<{ userId: string; memoryId: string; kind: string; key: string; createdAt: Date } | null>
  /** Those with a session, that did not get it yet. */
  phones(userId: string, notificationId: string, now: Date): Promise<Pick<Device, 'token' | 'language' | 'showsContent'>[]>
  sent(notificationId: string, deliveries: { token: string; ticket: string }[], checkKind: string, checkAt: Date): Promise<void>
  tickets(notificationId: string): Promise<{ token: string; ticket: string }[]>
  forgetPhones(tokens: string[]): Promise<void>
}

export interface PushMessage {
  token: string
  /** The same one twice is seen once. */
  id: string
  title: string
  body: string
  data: Record<string, string>
}

/** `gone`: the app is not in that phone any more. `later`: it can be tried again. `refused`: it can't. */
export type PushResult = { ticket: string; problem?: undefined } | { ticket?: undefined; problem: 'gone' | 'later' | 'refused' }

export interface PushSender {
  /** One result for each, in order. It does not fail. */
  send(messages: PushMessage[]): Promise<PushResult[]>
  /** Of those tickets, the ones of phones without the app. */
  gone(tickets: string[]): Promise<string[]>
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

/** `exists`: it was already there, and nothing changed. `changed`: someone else changed it after `seenAt`. */
export type Written = 'saved' | 'exists' | 'changed'

export interface CompanyRepository {
  get(spaceId: string): Promise<Company>
  saveSettings(spaceId: string, settings: CompanySettings): Promise<void>
  savePermissions(spaceId: string, permissions: PermissionTable): Promise<void>
  /** False if the id is of another company. */
  saveDepartment(spaceId: string, department: Department): Promise<boolean>
  removeDepartment(spaceId: string, id: string): Promise<void>
  /** By name. */
  products(spaceId: string): Promise<Product[]>
  /** `seenAt`: null for a new one. */
  saveProduct(spaceId: string, product: Product, seenAt: Date | null): Promise<Written>
}

/** Only those that the employee can see, in all of them. */
/**
 * How a company writes to its customers. Each one is an adapter: today a simulated one, later WhatsApp.
 * What arrives goes to `CustomerChat.receive` and `CustomerChat.heard`, once its adapter knows who it comes from.
 */
export interface CustomerChannel {
  /** As it is kept in each message. */
  readonly name: string
  readonly limits: ChannelLimits
  /** What is known at once. The rest is heard later. */
  send(to: Customer, message: { id: string; text: string; buttons: string[] }): Promise<Delivery>
}

export interface CustomerRepository {
  /** By name. */
  list(who: Employee, filter: { query?: string | undefined; cursor?: string | undefined; limit: number }): Promise<Page<Customer>>
  get(who: Employee, id: string): Promise<Customer | null>
  save(who: Employee, customer: Customer, seenAt: Date | null): Promise<Written | 'same_phone'>
  delete(who: Employee, id: string): Promise<boolean>
  /** The newest first. `channel`: only those of it. */
  messages(who: Employee, customerId: string, before: Date | undefined, limit: number, channel?: string): Promise<CustomerMessage[]>
  message(who: Employee, customerId: string, id: string): Promise<CustomerMessage | null>
  addMessage(who: Employee, message: CustomerMessage): Promise<boolean>
  /** When they last wrote by that channel. */
  lastReceived(who: Employee, customerId: string, channel: string): Promise<Date | null>
  /** Only if it is still as `known`. */
  setDelivery(id: string, known: Delivery | null, delivery: Delivery): Promise<void>
  clearMessages(who: Employee, customerId: string, channel: string): Promise<void>
  pulse(who: Employee, now: Date): Promise<{ customers: CustomerPulse[]; commitments: OverdueCommitment[] }>
}

export interface DealFilter {
  customerId?: string | undefined
  statuses?: DealStatus[] | undefined
  createdIn?: { from: Date; to: Date } | undefined
  /** Agreed in those days, and it still is. */
  soldIn?: { from: Date; to: Date } | undefined
  paid?: boolean | undefined
  limit: number
}

export interface DealRepository {
  /** The newest first. */
  list(who: Employee, filter: DealFilter): Promise<Deal[]>
  get(who: Employee, id: string): Promise<Deal | null>
  events(who: Employee, dealId: string): Promise<DealEvent[]>
  /** With what happened, in one go. False if the id is taken. */
  create(deal: Deal, event: DealEvent): Promise<boolean>
  /** False if it changed after `seenAt`. */
  save(who: Employee, deal: Deal, seenAt: Date, event: DealEvent): Promise<boolean>
}
