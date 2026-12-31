import 'dotenv/config'
import { pino } from 'pino'
import { compose } from './composition.ts'
import { readConfig } from './config.ts'

const config = readConfig(process.env)
const app = await compose(config, pino())

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    // A stalled client must not block the shutdown.
    setTimeout(() => process.exit(1), 10_000).unref()
    void app.close().then(() => process.exit(0))
  })
}

// Reachable from the local network, so the app can be tried on a phone.
await app.server.listen({ port: config.PORT, host: '0.0.0.0' })
app.indexer.start()
app.cleaner.start()
app.jobs.start()
app.notifier.start()
