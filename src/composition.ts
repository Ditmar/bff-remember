import type { FastifyBaseLogger, FastifyInstance } from 'fastify'
import { ConsoleEmail } from './adapters/email/console.ts'
import { NoEmail } from './adapters/email/none.ts'
import { SmtpEmail } from './adapters/email/smtp.ts'
import { LocalEmbeddings } from './adapters/embeddings/local.ts'
import { VoyageEmbeddings } from './adapters/embeddings/voyage.ts'
import { createServer } from './adapters/http/server.ts'
import { PrismaFlags } from './adapters/persistence/prisma-flags.ts'
import { PrismaIdentity } from './adapters/persistence/prisma-identity.ts'
import { PrismaMemories } from './adapters/persistence/prisma-memories.ts'
import { connect } from './adapters/persistence/prisma.ts'
import { Auth } from './application/auth.ts'
import { Flags } from './application/flags.ts'
import { Indexer } from './application/indexer.ts'
import { Memories } from './application/memories.ts'
import type { Clock, EmailSender, EmbeddingGenerator } from './application/ports.ts'
import { Search } from './application/search.ts'
import type { Config } from './config.ts'

export interface Overrides {
  email?: EmailSender | undefined
  embeddings?: EmbeddingGenerator
  clock?: Clock
}

export interface Application {
  server: FastifyInstance
  indexer: Indexer
  flags: Flags
  close(): Promise<void>
}

/** The only place that knows which adapter fills each port. */
export async function compose(
  config: Config,
  logger: FastifyBaseLogger,
  overrides: Overrides = {},
): Promise<Application> {
  const clock = overrides.clock ?? (() => new Date())
  const embeddings = overrides.embeddings ?? chooseEmbeddings(config)
  const email = overrides.email ?? chooseEmail(config)

  const db = connect(config.DATABASE_URL)
  const defaultLanguage = config.SEARCH_LANGUAGE === 'spanish' ? 'es' : 'en'
  const repository = new PrismaMemories(db, defaultLanguage, embeddings.model)
  const indexer = new Indexer(repository, embeddings, logger, clock)
  const flags = new Flags(new PrismaFlags(db), logger, clock, config.flags)
  const auth = new Auth(new PrismaIdentity(db), email, config.CODE_SECRET, flags, logger, clock)

  const server = await createServer(
    {
      auth,
      identity: auth,
      flags,
      memories: new Memories(repository, indexer.notify, clock),
      search: new Search(repository, embeddings, logger),
      checkHealth: async () => {
        await db.$queryRaw`SELECT 1`
      },
    },
    {
      logger,
      webOrigins: config.WEB_ORIGINS,
      trustedProxies: config.TRUSTED_PROXIES,
      docs: config.APP_ENV === 'development',
    },
  )
  return {
    server,
    indexer,
    flags,
    async close() {
      await server.close()
      await indexer.stop()
      await db.$disconnect()
    },
  }
}

function chooseEmbeddings(c: Config): EmbeddingGenerator {
  return c.EMBEDDINGS === 'voyage' && c.VOYAGE_API_KEY
    ? new VoyageEmbeddings(c.VOYAGE_API_KEY, c.VOYAGE_MODEL, c.VOYAGE_MIN_SIMILARITY)
    : new LocalEmbeddings()
}

function chooseEmail(c: Config): EmailSender {
  if (c.EMAIL === 'none') return new NoEmail()
  return c.EMAIL === 'smtp' && c.SMTP_URL && c.EMAIL_FROM
    ? new SmtpEmail(c.SMTP_URL, c.EMAIL_FROM)
    : new ConsoleEmail()
}
