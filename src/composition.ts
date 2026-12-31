import type { FastifyBaseLogger, FastifyInstance } from 'fastify'
import { AnthropicAi } from './adapters/ai/anthropic.ts'
import { OpenAi } from './adapters/ai/openai.ts'
import { OpenAiTranscriber } from './adapters/ai/openai-transcriber.ts'
import { priceOf } from './adapters/ai/prices.ts'
import { ConsoleEmail } from './adapters/email/console.ts'
import { NoEmail } from './adapters/email/none.ts'
import { SmtpEmail } from './adapters/email/smtp.ts'
import { LocalEmbeddings } from './adapters/embeddings/local.ts'
import { VoyageEmbeddings } from './adapters/embeddings/voyage.ts'
import { WorkerInspector } from './adapters/files/inspector.ts'
import { RuleClassifier } from './adapters/intents/rules.ts'
import { ExpoPush } from './adapters/push/expo.ts'
import { LibPhoneNumbers } from './adapters/phones/libphonenumber.ts'
import { S3PhotoStorage } from './adapters/storage/s3.ts'
import { createServer } from './adapters/http/server.ts'
import { mcpRoutes } from './adapters/mcp/routes.ts'
import { PrismaAiCalls } from './adapters/persistence/prisma-ai-calls.ts'
import { PrismaCompanies } from './adapters/persistence/prisma-companies.ts'
import { SimulatedChannel } from './adapters/channels/simulated.ts'
import { PrismaCustomers } from './adapters/persistence/prisma-customers.ts'
import { PrismaDeals } from './adapters/persistence/prisma-deals.ts'
import { PrismaDocuments } from './adapters/persistence/prisma-documents.ts'
import { PrismaFacts } from './adapters/persistence/prisma-facts.ts'
import { PrismaFlags } from './adapters/persistence/prisma-flags.ts'
import { PrismaJobs } from './adapters/persistence/prisma-jobs.ts'
import { PrismaLoans } from './adapters/persistence/prisma-loans.ts'
import { PrismaNotifications } from './adapters/persistence/prisma-notifications.ts'
import { PrismaMembers } from './adapters/persistence/prisma-members.ts'
import { PrismaPhotos } from './adapters/persistence/prisma-photos.ts'
import { PrismaIdentity } from './adapters/persistence/prisma-identity.ts'
import { PrismaMemories } from './adapters/persistence/prisma-memories.ts'
import { PrismaSpaces } from './adapters/persistence/prisma-spaces.ts'
import { connect } from './adapters/persistence/prisma.ts'
import { Ai } from './application/ai.ts'
import { Auth } from './application/auth.ts'
import { Companies } from './application/companies.ts'
import { CustomerChat } from './application/customer-chat.ts'
import { Customers } from './application/customers.ts'
import { ReplyProposer } from './application/reply-proposer.ts'
import { Deals } from './application/deals.ts'
import { Devices } from './application/devices.ts'
import { Documents } from './application/documents.ts'
import { Facts } from './application/facts.ts'
import { ContextReader } from './application/context-reader.ts'
import { FileReader, READ_FILE } from './application/file-reader.ts'
import { Flags } from './application/flags.ts'
import { Indexer } from './application/indexer.ts'
import { Intents } from './application/intents.ts'
import { Jobs } from './application/jobs.ts'
import { Loans } from './application/loans.ts'
import { Members } from './application/members.ts'
import { Memories } from './application/memories.ts'
import { CHECK, Notifier, SEND } from './application/notifier.ts'
import { PhotoCleaner } from './application/photo-cleaner.ts'
import { Photos } from './application/photos.ts'
import type {
  AiProvider, Clock, EmailSender, EmbeddingGenerator, IntentClassifier, PhoneNumbers, PhotoStorage, PushSender, Transcriber,
} from './application/ports.ts'
import { READ_MEMORY, Reader } from './application/reader.ts'
import { Search } from './application/search.ts'
import { Spaces } from './application/spaces.ts'
import { Things } from './application/things.ts'
import { Agent } from './application/agent/agent.ts'
import { Assistant } from './application/agent/assistant.ts'
import { Chat } from './application/chat.ts'
import { Conversations, FORGET_CHAT } from './application/conversations.ts'
import { PrismaConversations } from './adapters/persistence/prisma-conversations.ts'
import { writeTools } from './application/tools/write-tools.ts'
import { Actions, CLOSE_ACTION } from './application/actions.ts'
import { PrismaActions } from './adapters/persistence/prisma-actions.ts'
import { readTools } from './application/tools/read-tools.ts'
import { Toolbox } from './application/tools/toolbox.ts'
import { Suggester } from './application/suggestions.ts'
import type { Config } from './config.ts'

export interface Overrides {
  /** Null: a server without an AI. */
  ai?: AiProvider | null
  transcriber?: Transcriber | null
  email?: EmailSender | undefined
  embeddings?: EmbeddingGenerator
  classifier?: IntentClassifier
  phones?: PhoneNumbers
  clock?: Clock
  /** Null: a server that can't warn phones. */
  push?: PushSender | null
  /** Null: a server without photo storage. */
  photoStorage?: PhotoStorage | null
}

export interface Application {
  server: FastifyInstance
  toolbox: Toolbox
  assistant: Assistant
  conversations: Conversations
  /** For the evaluations. */
  memories: Memories
  spaces: Spaces
  indexer: Indexer
  flags: Flags
  cleaner: PhotoCleaner
  jobs: Jobs
  notifier: Notifier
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
  const repository = new PrismaMemories(db, defaultLanguage, embeddings.model, clock)
  const indexer = new Indexer(repository, embeddings, logger, clock)
  const photoStorage = overrides.photoStorage === undefined ? choosePhotoStorage(config) : overrides.photoStorage
  // Without somewhere to keep them, nobody can add photos.
  const push = overrides.push === undefined ? choosePush(config) : overrides.push
  const provider = overrides.ai === undefined ? chooseAi(config) : overrides.ai
  const fixed = {
    ...config.flags, ...(!photoStorage && { photos: false, documents: false }), ...(!push && { serverNotifications: false }), ...(!provider && { assistedSave: false }),
  }
  const flags = new Flags(new PrismaFlags(db), logger, clock, fixed)
  const intents = new Intents(overrides.classifier ?? new RuleClassifier(), logger)
  const photoRepository = new PrismaPhotos(db, clock)
  const cleaner = new PhotoCleaner(photoRepository, photoStorage, logger, clock)
  const spaces = new Spaces(new PrismaSpaces(db))
  const jobs = new Jobs(new PrismaJobs(db), logger, clock)
  const ai = provider && new Ai(provider, new PrismaAiCalls(db), config.AI_MONTHLY_BUDGET_USD, logger, clock, overrides.transcriber === undefined ? chooseTranscriber(config) : overrides.transcriber)
  const factRepository = new PrismaFacts(db, clock)
  const reader = new Reader(flags, () => memories, factRepository, ai, clock)
  const notify = () => {
    indexer.notify()
    jobs.notify()
    cleaner.notify()
  }
  const phones = overrides.phones ?? new LibPhoneNumbers()
  const companyRepository = new PrismaCompanies(db)
  const customerRepository = new PrismaCustomers(db)
  const dealRepository = new PrismaDeals(db)
  const companies = new Companies(spaces, companyRepository, flags, clock)
  const customers = new Customers(companies, customerRepository, companyRepository, spaces, phones, clock)
  const memories: Memories = new Memories(repository, spaces, notify, clock, reader.plan, customers.check, () => flags.isOn('series'))
  jobs.on(READ_MEMORY, reader.read)
  const documentRepository = new PrismaDocuments(db, clock, defaultLanguage)
  const inspector = new WorkerInspector()
  const fileReader = new FileReader(
    flags, () => memories, documentRepository, factRepository, photoStorage, inspector, reader, ai, notify, clock,
  )
  jobs.on(READ_FILE, fileReader.read)
  const limits = { bytes: config.DOCUMENT_MAX_MB * 1024 * 1024, pages: config.DOCUMENT_MAX_PAGES, seconds: config.DOCUMENT_MAX_SECONDS }
  const facts = new Facts(factRepository, memories)
  const notifications = new PrismaNotifications(db)
  const loanRepository = new PrismaLoans(db, clock)
  const things = new Things(repository, loanRepository)
  const notifier = new Notifier(notifications, repository, things, push, flags, jobs, logger, clock)
  jobs.on(SEND, notifier.send)
  jobs.on(CHECK, notifier.check)
  const auth = new Auth(new PrismaIdentity(db), email, config.CODE_SECRET, flags, logger, clock)

  const members = new Members(spaces, new PrismaMembers(db), flags, notify, clock)
  const search = new Search(repository, embeddings, logger)
  const documents = new Documents(
    documentRepository, memories, photoRepository, photoStorage, inspector, fileReader, flags, limits, logger, notify, clock,
  )
  // A new tool is written once and added here: the agent and MCP offer it.
  const actions = new Actions(new PrismaActions(db), spaces, clock)
  jobs.on(CLOSE_ACTION, actions.close)
  const toolbox = new Toolbox(
    [...readTools({ memories, search, documents, members }), ...writeTools(memories, clock)], spaces, actions, memories, members, logger,
  )

  const agent = ai && new Agent(ai, toolbox, {
    steps: config.AGENT_MAX_STEPS, toolCalls: config.AGENT_MAX_TOOL_CALLS, timeoutMs: config.AGENT_TIMEOUT_SECONDS * 1_000, budget: config.AGENT_TASK_BUDGET_USD,
  }, logger)
  const assistant = new Assistant(toolbox, agent, flags, clock)
  const conversations = new Conversations({ repository: new PrismaConversations(db, clock), assistant, actions, spaces, memories, members, flags, logger }, {
    context: { messages: config.CHAT_CONTEXT_MESSAGES, minutes: config.CHAT_CONTEXT_MINUTES }, retentionDays: config.CHAT_RETENTION_DAYS, claimMs: (config.AGENT_TIMEOUT_SECONDS + 30) * 1_000,
  }, clock)
  actions.whenAccepted(conversations.accepted)
  jobs.on(FORGET_CHAT, conversations.forget)

  const server = await createServer(
    {
      actions,
      auth,
      clock,
      chat: new Chat(conversations, actions),
      companies,
      customers,
      customerChat: new CustomerChat(customers, customerRepository, new SimulatedChannel(), new ReplyProposer(dealRepository, companyRepository, ai, logger), flags, clock),
      deals: new Deals(companies, dealRepository, customerRepository, companyRepository, clock),
      devices: new Devices(notifications, clock),
      facts,
      loans: new Loans(loanRepository),
      members,
      things,
      identity: auth,
      flags,
      photos: new Photos(photoRepository, memories, photoRepository, photoStorage, flags, logger, notify, clock, fileReader.plan),
      documents,
      fileReader,
      memories,
      contextReader: new ContextReader(flags, ai, logger, clock),
      suggester: new Suggester(flags, intents, phones, logger),
      spaces,
      search,
      checkHealth: async () => {
        await db.$queryRaw`SELECT 1`
      },
    },
    {
      logger,
      maxDocumentBytes: limits.bytes,
      webOrigins: config.WEB_ORIGINS,
      trustedProxies: config.TRUSTED_PROXIES,
      docs: config.APP_ENV === 'development',
    },
  )
  await server.register(mcpRoutes({ toolbox, identity: auth, flags }), { prefix: '/v1' })
  return {
    server,
    toolbox,
    assistant,
    conversations,
    memories,
    spaces,
    indexer,
    flags,
    cleaner,
    jobs,
    notifier,
    async close() {
      await server.close()
      await indexer.stop()
      await notifier.stop()
      await cleaner.stop()
      await jobs.stop()
      await db.$disconnect()
    },
  }
}

/** Another AI is another adapter of `AiProvider`, chosen here. */
function chooseAi(c: Config): AiProvider | null {
  const [input, cached, output] = c.AI_PRICE ?? []
  const price = c.AI_PRICE ? { input: input!, cached: cached!, output: output! } : priceOf(c.AI_PROVIDER_DEFAULT_MODEL)
  if (!c.AI_PROVIDER_API_KEY || !price) return null
  return c.AI_PROVIDER === 'anthropic'
    ? new AnthropicAi(c.AI_PROVIDER_API_KEY, c.AI_PROVIDER_DEFAULT_MODEL, price, c.AI_PROVIDER_API_URL)
    : new OpenAi(c.AI_PROVIDER_API_URL ?? 'https://api.openai.com/v1/chat/completions', c.AI_PROVIDER_API_KEY, c.AI_PROVIDER_DEFAULT_MODEL, price)
}

const choosePush = (c: Config): PushSender | null => (c.PUSH === 'expo' ? new ExpoPush(c.EXPO_ACCESS_TOKEN) : null)

const chooseTranscriber = (c: Config): Transcriber | null =>
  c.AI_PROVIDER_API_KEY && c.AI_PROVIDER === 'openai'
    ? new OpenAiTranscriber(c.AI_TRANSCRIPTION_URL, c.AI_PROVIDER_API_KEY, c.AI_TRANSCRIPTION_MODEL, c.AI_TRANSCRIPTION_PRICE)
    : null

function chooseEmbeddings(c: Config): EmbeddingGenerator {
  return c.EMBEDDINGS === 'voyage' && c.VOYAGE_API_KEY
    ? new VoyageEmbeddings(c.VOYAGE_API_KEY, c.VOYAGE_MODEL, c.VOYAGE_MIN_SIMILARITY)
    : new LocalEmbeddings()
}

function choosePhotoStorage(c: Config): PhotoStorage | null {
  const { PHOTOS_ENDPOINT: endpoint, PHOTOS_BUCKET: bucket, PHOTOS_ACCESS_KEY_ID: accessKeyId } = c
  const { PHOTOS_SECRET_ACCESS_KEY: secretAccessKey, PHOTOS_REGION: region } = c
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null
  return new S3PhotoStorage({ endpoint, bucket, accessKeyId, secretAccessKey, region })
}

function chooseEmail(c: Config): EmailSender {
  if (c.EMAIL === 'none') return new NoEmail()
  return c.EMAIL === 'smtp' && c.SMTP_URL && c.EMAIL_FROM
    ? new SmtpEmail(c.SMTP_URL, c.EMAIL_FROM)
    : new ConsoleEmail()
}
