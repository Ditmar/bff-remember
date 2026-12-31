import cors from '@fastify/cors'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import swagger from '@fastify/swagger'
import swaggerUi from '@fastify/swagger-ui'
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify'
import { jsonSchemaTransform, serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod'
import type { Actions } from '../../application/actions.ts'
import type { Auth } from '../../application/auth.ts'
import type { Chat } from '../../application/chat.ts'
import type { Companies } from '../../application/companies.ts'
import type { CustomerChat } from '../../application/customer-chat.ts'
import type { ContextReader } from '../../application/context-reader.ts'
import type { Customers } from '../../application/customers.ts'
import type { Deals } from '../../application/deals.ts'
import type { Devices } from '../../application/devices.ts'
import type { Documents } from '../../application/documents.ts'
import type { Facts } from '../../application/facts.ts'
import type { FileReader } from '../../application/file-reader.ts'
import type { Flags } from '../../application/flags.ts'
import type { Loans } from '../../application/loans.ts'
import type { Members } from '../../application/members.ts'
import type { Memories } from '../../application/memories.ts'
import type { Photos } from '../../application/photos.ts'
import type { Clock, IdentityProvider } from '../../application/ports.ts'
import type { Search } from '../../application/search.ts'
import type { Spaces } from '../../application/spaces.ts'
import type { Suggester } from '../../application/suggestions.ts'
import type { Things } from '../../application/things.ts'
import { actionRoutes } from './action-routes.ts'
import { authRoutes } from './auth-routes.ts'
import { handleErrors } from './errors.ts'
import { chatRoutes } from './chat-routes.ts'
import { simulatorRoutes } from './simulator-routes.ts'
import { companyRoutes } from './company-routes.ts'
import { deviceRoutes } from './device-routes.ts'
import { documentRoutes } from './document-routes.ts'
import { flagRoutes } from './flag-routes.ts'
import { loanRoutes } from './loan-routes.ts'
import { memoryRoutes } from './memory-routes.ts'
import { spaceRoutes } from './space-routes.ts'
import { thingRoutes } from './thing-routes.ts'

export interface Services {
  actions: Actions
  auth: Auth
  chat: Chat
  clock: Clock
  companies: Companies
  contextReader: ContextReader
  customerChat: CustomerChat
  customers: Customers
  deals: Deals
  devices: Devices
  documents: Documents
  facts: Facts
  fileReader: FileReader
  identity: IdentityProvider
  flags: Flags
  loans: Loans
  members: Members
  memories: Memories
  photos: Photos
  search: Search
  spaces: Spaces
  suggester: Suggester
  things: Things
  /** Throws if the database does not respond. */
  checkHealth: () => Promise<void>
}

export interface ServerOptions {
  logger: FastifyBaseLogger
  webOrigins: string[]
  trustedProxies: number
  docs: boolean
  maxDocumentBytes: number
}

export async function createServer(services: Services, options: ServerOptions): Promise<FastifyInstance> {
  const app: FastifyInstance = Fastify({
    loggerInstance: options.logger,
    // Counted from the server: the rest of X-Forwarded-For can be forged.
    trustProxy: (_address, hop) => hop < options.trustedProxies,
    requestTimeout: 30_000,
    bodyLimit: 64 * 1024,
  })
  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)
  handleErrors(app)

  await app.register(helmet)
  await app.register(cors, { origin: options.webOrigins, methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] })
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute' })
  if (options.docs) {
    await app.register(swagger, {
      openapi: {
        info: { title: 'Recuerda API', version: '1' },
        components: { securitySchemes: { token: { type: 'http', scheme: 'bearer' } } },
      },
      transform: jsonSchemaTransform,
    })
    await app.register(swaggerUi, { routePrefix: '/docs' })
  }

  app.get('/v1/health', { schema: { tags: ['health'] } }, async () => {
    await services.checkHealth()
    return { status: 'ok' }
  })
  await app.register(flagRoutes(services), { prefix: '/v1' })
  await app.register(authRoutes(services), { prefix: '/v1' })
  await app.register(spaceRoutes(services), { prefix: '/v1' })
  await app.register(memoryRoutes(services), { prefix: '/v1' })
  await app.register(documentRoutes(services, options.maxDocumentBytes), { prefix: '/v1' })
  await app.register(deviceRoutes(services), { prefix: '/v1' })
  await app.register(actionRoutes(services), { prefix: '/v1' })
  await app.register(chatRoutes(services), { prefix: '/v1' })
  await app.register(simulatorRoutes(services), { prefix: '/v1' })
  await app.register(loanRoutes(services), { prefix: '/v1' })
  await app.register(thingRoutes(services), { prefix: '/v1' })
  await app.register(companyRoutes(services), { prefix: '/v1' })
  return app
}
