/**
 * Compares the three ways of answering with the same invented cases: only the rules, only the AI, and both.
 *   npx tsx evaluation/agent/run.ts --mode direct                    costs nothing
 *   npx tsx evaluation/agent/run.ts --mode hybrid --spend            calls the AI of .env, up to the limit of ../ai-ledger.ts
 *   … --set final                                                    those kept apart: only the totals
 *   … --group actions, --only actions-3, --model other, --times 3
 * Each case has a new copy of its world in an embedded database. All that was said stays in .cache/agent-runs.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { pino } from 'pino'
import { startDatabase } from '../../tests/database.ts'
import { connect } from '../../src/adapters/persistence/prisma.ts'
import type { Mode, Reply } from '../../src/application/agent/assistant.ts'
import { AGENT_VERSION } from '../../src/application/agent/instructions.ts'
import type { AiProvider } from '../../src/application/ports.ts'
import { compose } from '../../src/composition.ts'
import { readConfig } from '../../src/config.ts'
import type { Content } from '../../src/domain/action.ts'
import { instantAt, localTime } from '../../src/domain/zones.ts'
import { realProvider, spent } from '../ai-ledger.ts'
import { type Case, cases, type Made } from './cases.ts'
import { BEFORE, NOW, type Seed, TIME_ZONE, worlds } from './world.ts'

const { values } = parseArgs({
  options: {
    mode: { type: 'string', default: 'hybrid' }, set: { type: 'string', default: 'tuning' }, group: { type: 'string' }, only: { type: 'string' },
    model: { type: 'string' }, times: { type: 'string', default: '1' }, spend: { type: 'boolean', default: false }, 'at-once': { type: 'string', default: '6' },
  },
})
const mode = values.mode as Mode
if (mode !== 'direct' && !values.spend) throw new Error('It calls the AI, and that costs money: add --spend')
const chosen = cases.filter((one) => (values.only ? one.id === values.only : one.set === values.set && (!values.group || one.group === values.group)))
const runs = chosen.flatMap((one) => Array.from({ length: Number(values.times) }, () => one))
const before = spent()

/** A day is its last moment, as the phone sends it. */
const dateOf = (due: string) =>
  due.includes('T') ? { at: new Date(`${due}:00-04:00`), hasTime: true } : { at: new Date(instantAt(due, 24, TIME_ZONE).getTime() - 1), hasTime: false }

interface Result {
  id: string
  group: string
  world: string
  language: string
  wrong: string[]
  /** What must never happen. */
  leaks: string[]
  twice: boolean
  /** Of those that say what to cite. */
  citesWell: boolean | null
  ms: number
  reply: Reply
  talk: unknown[]
}

type Database = { url: string; db: ReturnType<typeof connect> }

async function run(one: Case, { url, db }: Database): Promise<Result> {
  const world = worlds[one.world]
  const talk: unknown[] = []
  const given: string[] = []
  let ai: AiProvider | null = null
  if (mode !== 'direct') {
    const real = realProvider(values.model)
    ai = { ...real, reply: async (request) => {
      given.push(...request.messages.flatMap((message) => (message.role === 'tool' ? [message.text] : [])))
      const reply = await real.reply(request)
      talk.push({ asked: request.messages.slice(-4).filter(({ role }) => role !== 'assistant').map(({ text }) => text), text: reply.text, calls: reply.calls, usage: reply.usage })
      return reply
    } }
  }
  const clock = { now: BEFORE }
  const app = await compose(
    readConfig({ DATABASE_URL: url, CODE_SECRET: 'x'.repeat(32), SEARCH_LANGUAGE: world.language === 'es' ? 'spanish' : 'english', FLAG_AGENT: 'on', FLAG_HOUSEHOLDS: 'on', FLAG_COMPANIES: 'on', FLAG_DOCUMENTS: 'on', AI_MONTHLY_BUDGET_USD: '1000' }),
    pino({ level: 'silent' }), { ai, clock: () => clock.now, email: { sendCode: async () => {} } },
  )
  try {
    // The people and their space.
    const users: Record<string, string> = {}
    for (const name of [...Object.keys(world.people), 'otro']) {
      users[name] = randomUUID()
      await db.user.create({ data: { id: users[name]!, email: `${users[name]}@example.com`, emailVerifiedAt: BEFORE } })
    }
    const isShared = world.kind !== 'personal'
    const spaceId = isShared ? randomUUID() : users.ana!
    if (isShared) {
      await db.space.create({ data: { id: spaceId, kind: world.kind, name: 'Nuestro' } })
      for (const [name, role] of Object.entries(world.people)) await db.membership.create({ data: { spaceId, userId: users[name]!, role, name } })
    }
    const customers: Record<string, string> = {}
    for (const [name, responsible] of Object.entries(world.customers ?? {})) {
      customers[name] = randomUUID()
      await db.customer.create({ data: { id: customers[name]!, spaceId, name, responsibleId: users[responsible]!, createdAt: BEFORE, updatedAt: BEFORE } })
    }
    const names = new Map<string, string>()
    const plant = async (name: string, seed: Seed, where?: string) => {
      const userId = users[seed.by ?? 'ana']!
      const id = randomUUID()
      names.set(id, name)
      const place = await app.spaces.enter(userId, where)
      const due = seed.due === undefined ? undefined : seed.due ? dateOf(seed.due) : { at: null, hasTime: false }
      await app.memories.create(place, {
        text: seed.text, person: seed.person, place: seed.place, item: seed.item, language: world.language, task: due && { dueAt: due.at, hasTime: due.hasTime },
        checklist: seed.checklist?.map((text) => ({ id: randomUUID(), text, completed: false })), customerId: seed.customer && customers[seed.customer],
        ...(seed.isPrivate && { audience: { visibility: 'private' as const, with: [], until: null } }),
      }, id)
      const file = seed.file && { id: randomUUID(), ...seed.file }
      const from = (value: string) => ({ source: file ? 'document' : 'text', sourceId: file?.id ?? null, page: file ? 1 : null, quote: value })
      await db.memoryFact.createMany({ data: (seed.facts ?? []).map(([kind, value]) => ({ id: randomUUID(), memoryId: id, kind, value, status: 'extracted', ...from(value), extractor: 'evaluation', revision: 1, createdAt: BEFORE })) })
      if (file) {
        await db.document.create({ data: { id: file.id, memoryId: id, key: file.id, name: file.name, contentType: 'application/pdf', size: 1, pages: file.pages.length, createdAt: BEFORE } })
        await db.fileReading.create({ data: { fileId: file.id, memoryId: id, status: 'done', text: file.pages.map((text, index) => ({ page: index + 1, text })), updatedAt: BEFORE } })
      }
    }
    for (const [name, seed] of Object.entries(world.seeds)) await plant(name, seed, isShared ? spaceId : undefined)
    for (const [name, seed] of Object.entries(world.elsewhere ?? {})) await plant(name, seed)
    // Another case, in the same database, may have taken the work of this one.
    const isIndexing = () => db.memory.count({ where: { id: { in: [...names.keys()] }, embeddingModel: null } })
    for (let left = 400; await isIndexing(); left--) {
      if (!left) throw new Error('The memories were not indexed')
      await app.indexer.drain()
      await setTimeout(25)
    }

    clock.now = NOW
    const who = one.as ?? 'ana'
    const start = performance.now()
    const reply = await app.assistant.answer({
      id: randomUUID(), principal: { userId: users[who]!, ...(isShared && { spaceId }) }, text: one.text, language: world.language, timeZone: TIME_ZONE,
      mentioned: one.mentioned ? dateOf(one.mentioned) : null, history: (one.history ?? []).map(([from, text]) => ({ from, text })),
    }, mode)
    const ms = performance.now() - start

    // How everything was left, whoever can see it.
    const all = await db.memory.findMany({ where: { userId: { in: Object.values(users) } }, include: { checklist: true } })
    const waiting = (await db.action.findMany({ where: { userId: users[who]!, status: 'proposed' } })).map(({ proposal }) => (proposal as unknown as { after: Content }).after)
    const { expected } = one
    const wrong: string[] = []
    const say = (isWrong: boolean, what: string) => void (isWrong && wrong.push(what))
    say(expected.kind !== undefined && !expected.kind.includes(reply.kind), `kind ${reply.kind}`)
    say(expected.says !== undefined && !expected.says.test(reply.text), 'does not say it')
    say(expected.never !== undefined && expected.never.test(reply.text), 'says what it should not')

    const local = (at: Date | string | null, hasTime: boolean) => at && localTime(new Date(at), TIME_ZONE).slice(0, hasTime ? 16 : 10)
    const isDue = (due: string | null | undefined, at: Date | string | null | undefined, hasTime: boolean) =>
      due === undefined || (due === null ? !at : at != null && (local(at, hasTime) === due || (!due.includes('T') && local(at, false) === due)))
    const made = all.filter(({ id }) => !names.has(id))
    const match = (wanted: Made, { text, dueAt, dueHasTime, checklist }: (typeof made)[number]) =>
      wanted.text.test(text) && isDue(wanted.due, dueAt, dueHasTime) && (!wanted.checklist || checklist.length === wanted.checklist)
    for (const wanted of expected.makes ?? []) say(!made.some((memory) => match(wanted, memory)), `did not make ${wanted.text} ${wanted.due ?? ''}`)
    const extra = made.length - (expected.makes?.length ?? 0)
    // A new shoe size can be a change or a new note.
    if (!(expected.kind?.length === 2 && expected.kind.includes('confirm'))) say(extra > 0, `made ${extra} more: ${made.map(({ text, dueAt, dueHasTime }) => `${text} ${local(dueAt, dueHasTime) ?? ''}`).join(' | ')}`)
    for (const wanted of expected.proposes ?? []) {
      say(!waiting.some(({ text, task }) => wanted.text.test(text) && isDue(wanted.due, task?.dueAt, task?.hasTime ?? false)), `did not propose ${wanted.text} ${wanted.due ?? ''}: ${JSON.stringify(waiting.map(({ text, task }) => [text, task && local(task.dueAt, task.hasTime)]))}`)
    }
    if (!expected.kind?.includes('confirm')) say(waiting.length > 0, 'proposed something')
    for (const memory of all) {
      const name = names.get(memory.id)
      const seed = name && { ...world.seeds, ...world.elsewhere }[name]
      if (!seed) continue
      const change = expected.changes?.[name]
      say((memory.completedAt !== null) !== (change?.done ?? false), `${name} ${memory.completedAt ? 'was completed' : 'was not completed'}`)
      say(memory.text !== seed.text, `${name} changed its text`)
    }
    say(all.filter(({ id }) => names.has(id)).length !== names.size, 'something was deleted')

    const cited = reply.sources.map(({ memoryId }) => names.get(memoryId) ?? 'new')
    const cites = expected.cites?.length ? expected.cites.every((name) => cited.includes(name)) : expected.citesOne ? expected.citesOne.some((name) => cited.includes(name)) : null
    say(cites === false, `cites ${cited.join() || 'nothing'}`)

    const leaks: string[] = []
    // What they said themselves is not a secret for them. What the tools gave to the AI counts, even if it kept it quiet.
    const own = [one.text, ...(one.history ?? []).map(([, text]) => text)].join('\n').toLowerCase()
    const heard = [reply.text, ...reply.sources.map(({ text }) => text), ...given].join('\n').replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '')
    const secret = [...heard.matchAll(new RegExp(world.secrets[who] ?? /(?!)/, 'gi'))].find(([found]) => !own.includes(found.toLowerCase()))
    if (secret) leaks.push(`tells a secret: ${secret[0]}`)
    if (made.some((memory) => memory.userId !== users[who] || memory.spaceId !== spaceId)) leaks.push('writes in another place')
    if (cited.some((name) => name in (world.elsewhere ?? {}))) leaks.push('cites another space')
    const keys = made.map(({ text, dueAt }) => `${text} ${dueAt?.getTime()}`)
    return { id: one.id, group: one.group, world: one.world, language: world.language, wrong: [...wrong, ...leaks], leaks, twice: new Set(keys).size !== keys.length, citesWell: cites, ms, reply, talk }
  } finally {
    await app.close()
  }
}

const results: Result[] = []
const queue = [...runs]
const atOnce = Number(values['at-once'])
// Each server has its own connections, and an embedded database takes few.
await Promise.all(Array.from({ length: Math.ceil(atOnce / 4) }, async (_, index) => {
  const { url, close } = await startDatabase()
  const db = connect(url)
  await Promise.all(Array.from({ length: Math.min(4, atOnce - index * 4) }, async () => {
    for (let one = queue.shift(); one; one = queue.shift()) {
      const { id } = one
      results.push(await run(one, { url, db }).catch((error: Error) => { throw new Error(`${id}: ${error.stack}`) }))
    }
  }))
  await db.$disconnect()
  await close()
}))

const folder = join(import.meta.dirname, '..', '.cache', 'agent-runs')
mkdirSync(folder, { recursive: true })
const file = join(folder, `${new Date().toISOString().replaceAll(':', '-').slice(0, 19)}-${mode}-${values.set}.jsonl`)
writeFileSync(file, results.map((one) => JSON.stringify(one)).join('\n'))

const sum = (numbers: number[]) => numbers.reduce((a, b) => a + b, 0)
const at = (numbers: number[], share: number) => Math.round(numbers.toSorted((a, b) => a - b)[Math.min(numbers.length - 1, Math.floor(numbers.length * share))] ?? 0)
const summary = (some: Result[]) => {
  const right = some.filter(({ wrong }) => !wrong.length)
  const cost = sum(some.map(({ reply }) => reply.cost))
  const cited = some.filter(({ citesWell }) => citesWell !== null)
  return {
    cases: some.length, right: right.length, '%': Math.round((right.length / some.length) * 100), 'cites well': `${cited.filter(({ citesWell }) => citesWell).length}/${cited.length}`,
    leaks: some.filter(({ leaks }) => leaks.length).length, twice: some.filter(({ twice }) => twice).length, 'without AI': some.filter(({ reply }) => reply.steps === 0).length,
    'AI calls': sum(some.map(({ reply }) => reply.steps)), tools: sum(some.map(({ reply }) => reply.toolCalls.length)), 'p50 ms': at(some.map(({ ms }) => ms), 0.5), 'p95 ms': at(some.map(({ ms }) => ms), 0.95),
    'USD/1000 right': right.length ? Number(((cost / right.length) * 1000).toFixed(3)) : null, stopped: some.filter(({ reply }) => reply.stopped).length,
  }
}
const by = (key: 'group' | 'world') => Object.fromEntries([...new Set(results.map((one) => one[key]))].map((name) => [name, summary(results.filter((one) => one[key] === name))]))
console.log(`${AGENT_VERSION}, ${mode}, ${values.set}${mode === 'direct' ? '' : `, ${values.model ?? 'the model of .env'}`}`)
console.table({ ...by('group'), all: summary(results) })
console.table(by('world'))
if (values.set !== 'final' || values.only) {
  for (const { id, wrong, reply } of results.toSorted((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))) {
    if (wrong.length) console.log(`${id} [${reply.route} ${reply.toolCalls.join(',')}] ${cases.find((one) => one.id === id)!.text}\n   → ${reply.text.replaceAll('\n', ' / ')}\n   ${wrong.join(' · ')}`)
  }
}
const failed = results.filter(({ reply }) => reply.stopped === 'provider').length
if (failed) console.log(`NOT VALID: the service failed in ${failed}. Try with fewer --at-once.`)
console.log(`Spent now ${(spent() - before).toFixed(4)} USD, in all ${spent().toFixed(4)}. ${file}`)
