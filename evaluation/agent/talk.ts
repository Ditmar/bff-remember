/**
 * Whole conversations with the real AI, to be read by a person: npx tsx evaluation/agent/talk.ts --spend
 * It costs less than a cent and uses the same limit as ../ai-ledger.ts.
 */
import { randomUUID } from 'node:crypto'
import { pino } from 'pino'
import { startDatabase } from '../../tests/database.ts'
import { connect } from '../../src/adapters/persistence/prisma.ts'
import { compose } from '../../src/composition.ts'
import { readConfig } from '../../src/config.ts'
import { localTime } from '../../src/domain/zones.ts'
import { realProvider, spent } from '../ai-ledger.ts'
import { NOW, TIME_ZONE } from './world.ts'

if (!process.argv.includes('--spend')) throw new Error('It calls the AI, and that costs money: add --spend')

interface Talk {
  title: string
  saved?: string[]
  says: string[]
  /** Of all that the assistant said, in order, and of what was left saved. */
  expects: (said: string[], memories: { text: string; due: string | null; isDone: boolean }[]) => boolean
}
const talks: Talk[] = [
  {
    title: 'The tyres', says: ['Compré llantas a los 85.000 km', 'Ahora tengo 125.000', '¿Cuántos kilómetros tienen?', 'Recuérdame revisarlas en dos meses'],
    expects: (said, memories) => /40[.,]?000/.test(said[2]!) && memories.filter(({ due }) => due).length === 1 && memories.some(({ text, due }) => /llanta/i.test(text) && due?.slice(0, 10) === '2027-03-04'),
  },
  {
    title: 'Two vehicles', saved: ['Le puse llantas nuevas a la vagoneta a los 85.000 km', 'Le puse llantas nuevas al auto rojo a los 20.000 km'],
    says: ['¿A cuántos km le cambié las llantas?', 'El auto rojo', 'Ahora tiene 32.500, ¿cuánto recorrieron?'],
    expects: (said) => /vagoneta/i.test(said[0]!) && /rojo/i.test(said[0]!) && /20[.,]?000/.test(said[1]!) && /12[.,]?500/.test(said[2]!),
  },
  {
    title: 'It, that, the other one', saved: ['El pasaporte está en el cajón azul', 'Pagar la luz'],
    says: ['¿Qué tengo pendiente?', 'Ya la pagué', '¿Dónde está el pasaporte?', 'Recuérdame renovarlo el 1 de febrero'],
    expects: (_, memories) => memories.some(({ text, isDone }) => text === 'Pagar la luz' && isDone) && memories.some(({ text, due }) => /pasaporte/i.test(text) && due?.slice(0, 10) === '2027-02-01') && memories.length === 3,
  },
  {
    title: 'It changes its mind', saved: ['Cita con el dentista'], says: ['Recuérdame llamar a Rosa', 'Mañana a las 10', 'Mejor a las 11'],
    expects: (_, memories) => memories.filter(({ text }) => /Rosa/.test(text)).length === 1,
  },
]

const database = await startDatabase()
const db = connect(database.url)
const clock = { now: NOW }
const app = await compose(
  readConfig({ DATABASE_URL: database.url, CODE_SECRET: 'x'.repeat(32), SEARCH_LANGUAGE: 'spanish', FLAG_AGENT: 'on', AI_MONTHLY_BUDGET_USD: '1000' }),
  pino({ level: 'silent' }), { ai: realProvider(), clock: () => clock.now, email: { sendCode: async () => {} } },
)
const before = spent()
const wrong: string[] = []
for (const { title, saved = [], says, expects } of talks) {
  clock.now = NOW
  const userId = randomUUID()
  await db.user.create({ data: { id: userId, email: `${userId}@example.com`, emailVerifiedAt: NOW } })
  const place = await app.spaces.enter(userId)
  for (const text of saved) await app.memories.create(place, { text, language: 'es', task: /^Pagar/.test(text) ? { dueAt: null, hasTime: false } : undefined }, randomUUID())
  await app.indexer.drain()
  const answers: string[] = []
  console.log(`\n## ${title}`)
  for (const text of says) {
    clock.now = new Date(clock.now.getTime() + 60_000)
    const said = await app.conversations.say('app', { id: randomUUID(), principal: { userId }, text, language: 'es', timeZone: TIME_ZONE })
    await app.indexer.drain()
    const { message } = said as Extract<typeof said, { status: 'answered' }>
    answers.push(message.text)
    console.log(`> ${text}\n  ${message.text}   [${message.reply?.kind}${message.reply?.written.map(({ tool, status }) => ` ${tool} ${status}`) ?? ''}]`)
  }
  const rows = await db.memory.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } })
  const memories = rows.map(({ text, dueAt, dueHasTime, completedAt }) => ({ text, due: dueAt && localTime(dueAt, TIME_ZONE).slice(0, dueHasTime ? 16 : 10), isDone: completedAt !== null }))
  const isRight = expects(answers, memories)
  if (!isRight) wrong.push(title)
  console.log(isRight ? 'Right.' : `WRONG. Saved: ${JSON.stringify(memories)}`)
}
console.log(`\n${talks.length - wrong.length} of ${talks.length} right. Spent ${(spent() - before).toFixed(4)} USD.`)
await app.close()
await db.$disconnect()
await database.close()
