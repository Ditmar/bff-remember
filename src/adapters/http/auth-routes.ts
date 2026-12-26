import type { FastifyPluginAsync } from 'fastify'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { identityOf, requireIdentity } from './identity.ts'
import { email, errorOutput, sessionOutput } from './schemas.ts'
import type { Services } from './server.ts'

const tags = ['account']
const security = [{ token: [] }]
const perMinute = (max: number) => ({ rateLimit: { max, timeWindow: '1 minute' } })

export function authRoutes({ auth, identity }: Services): FastifyPluginAsync {
  return async (root) => {
    const app = root.withTypeProvider<ZodTypeProvider>()

    app.post(
      '/auth/codes',
      {
        config: perMinute(10),
        schema: {
          tags,
          summary: 'Email a login code',
          body: z.strictObject({ email }),
          response: { 202: z.object({ codeId: z.string(), expiresIn: z.number(), resendIn: z.number() }), '4xx': errorOutput },
        },
      },
      async (req, res) => res.status(202).send(await auth.requestCode(req.body.email, req.ip)),
    )

    app.post(
      '/auth/sessions',
      {
        config: perMinute(10),
        schema: {
          tags,
          summary: 'Sign in with the code; creates the account the first time',
          body: z.strictObject({ codeId: z.uuid(), code: z.string().regex(/^\d{6}$/, 'The code has 6 digits.') }),
          response: { 200: sessionOutput, '4xx': errorOutput },
        },
      },
      async (req) => auth.signIn(req.body.codeId, req.body.code),
    )

    app.post(
      '/auth/sessions/without-code',
      {
        config: perMinute(10),
        schema: {
          tags,
          summary: 'Sign in with just the email, while the emailVerification flag is off. 403 means that a code is needed',
          body: z.strictObject({ email }),
          response: { 200: sessionOutput, '4xx': errorOutput },
        },
      },
      async (req) => auth.signInWithoutCode(req.body.email),
    )

    app.post(
      '/auth/sessions/refresh',
      {
        config: perMinute(30),
        schema: {
          tags,
          summary: 'Exchange the refresh token for a new pair',
          body: z.strictObject({ refreshToken: z.string().max(200) }),
          response: { 200: sessionOutput, '4xx': errorOutput },
        },
      },
      async (req) => auth.refresh(req.body.refreshToken),
    )

    await root.register(async (scope) => {
      requireIdentity(scope, identity)
      const app = scope.withTypeProvider<ZodTypeProvider>()

      app.get(
        '/me',
        { schema: { tags, security, response: { 200: z.object({ id: z.string(), email: z.string() }) } } },
        async (req) => identityOf(req),
      )
      app.delete(
        '/me',
        { schema: { tags, security, summary: 'Delete the account and all its memories' } },
        async (req, res) => {
          await auth.deleteAccount(identityOf(req).id)
          return res.status(204).send()
        },
      )
      app.delete(
        '/auth/sessions/current',
        { schema: { tags, security, summary: 'Sign out' } },
        async (req, res) => {
          await auth.signOut(identityOf(req).sessionId)
          return res.status(204).send()
        },
      )
    })
  }
}
