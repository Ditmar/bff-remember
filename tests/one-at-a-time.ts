/**
 * All the connections to the embedded Postgres share one session, so two at once
 * overwrite each other's statements. This stands between, and lets each one finish
 * what it is doing, with its whole transaction, before the next.
 */
import { connect, createServer, type Socket } from 'node:net'

const READY = 'Z'.charCodeAt(0)
const SYNC = 'S'.charCodeAt(0)
const QUERY = 'Q'.charCodeAt(0)
const END = 'X'.charCodeAt(0)
const IDLE = 'I'.charCodeAt(0)

/** Calls `each` for every whole message. The first ones of a client have no type. */
function reader(each: (type: number, message: Buffer) => void, typed: () => boolean) {
  let pending = Buffer.alloc(0)
  return (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk])
    for (;;) {
      const head = typed() ? 1 : 0
      if (pending.length < head + 4) return
      const length = head + pending.readUInt32BE(head)
      if (pending.length < length) return
      const message = pending.subarray(0, length)
      pending = pending.subarray(length)
      each(head ? message[0]! : 0, message)
    }
  }
}

export async function oneAtATime(port: number): Promise<{ port: number; close: () => Promise<void> }> {
  let working: Socket | null = null
  const waiting: { client: Socket; start: () => void }[] = []
  const next = () => {
    const first = waiting.shift()
    working = first?.client ?? null
    first?.start()
  }
  const clients = new Set<Socket>()

  const server = createServer((client) => {
    clients.add(client)
    const upstream = connect(port, '127.0.0.1')
    let hasStarted = false
    /** Answers that are still to come. */
    let expected = 0
    let held: Buffer[] = []
    const send = (message: Buffer) => {
      if (working === client) return void upstream.write(message)
      held.push(message)
      if (held.length > 1) return
      const start = () => {
        for (const one of held) upstream.write(one)
        held = []
      }
      if (working) waiting.push({ client, start })
      else {
        working = client
        start()
      }
    }
    client.on('data', reader((type, message) => {
      if (type === END) return void upstream.end(message)
      if (!hasStarted || type === SYNC || type === QUERY) expected++
      hasStarted = true
      send(message)
    }, () => hasStarted))
    upstream.on('data', reader((type, message) => {
      client.write(message)
      if (type !== READY) return
      expected--
      if (expected <= 0 && message[5] === IDLE && working === client) next()
    }, () => true))
    const end = () => {
      clients.delete(client)
      client.destroy()
      upstream.destroy()
      const place = waiting.findIndex((one) => one.client === client)
      if (place >= 0) waiting.splice(place, 1)
      if (working === client) next()
    }
    for (const socket of [client, upstream]) socket.on('close', end).on('error', end)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return {
    port: (server.address() as { port: number }).port,
    async close() {
      for (const client of clients) client.destroy()
      await new Promise((done) => server.close(done))
    },
  }
}
