import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Identity, IdentityProvider } from '../../application/ports.ts'
import { AppError } from '../../domain/errors.ts'

const identities = new WeakMap<FastifyRequest, Identity>()

/** Requires a valid token on every route in this scope. */
export function requireIdentity(app: FastifyInstance, provider: IdentityProvider): void {
  // Not onRequest: it would run before the rate limit, leaving bad tokens unlimited.
  app.addHook('preParsing', async (req) => {
    const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1]
    const identity = token ? await provider.identify(token) : null
    if (!identity) throw unauthenticated()
    identities.set(req, identity)
  })
}

export function identityOf(req: FastifyRequest): Identity {
  const identity = identities.get(req)
  if (!identity) throw unauthenticated()
  return identity
}

function unauthenticated(): AppError {
  return new AppError('unauthenticated', 'Your session has ended. Sign in again.')
}
