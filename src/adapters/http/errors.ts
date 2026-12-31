import type { FastifyInstance } from 'fastify'
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod'
import { AppError, type ErrorCode } from '../../domain/errors.ts'

const STATUS: Record<ErrorCode, number> = {
  invalid_input: 400,
  past_date: 422,
  unauthenticated: 401,
  invalid_code: 401,
  code_required: 403,
  feature_off: 403,
  invalid_photo: 415,
  invalid_document: 415,
  too_large: 413,
  too_many_photos: 409,
  too_many_documents: 409,
  storage_failed: 502,
  forbidden: 403,
  email_not_verified: 403,
  not_found: 404,
  conflict: 409,
  cancelled: 409,
  expired: 410,
  not_a_task: 409,
  too_many_requests: 429,
  email_not_sent: 502,
}

const body = (code: string, message: string, fields?: Record<string, string>) => ({
  error: { code, message, ...(fields && { fields }) },
})

/** Every error response looks like { error: { code, message, fields? } }. */
export function handleErrors(app: FastifyInstance): void {
  app.setErrorHandler((err: Error & { statusCode?: number }, req, res) => {
    if (err instanceof AppError) return res.status(STATUS[err.code]).send(body(err.code, err.message, err.fields))
    if (hasZodFastifySchemaValidationErrors(err)) {
      const fields = Object.fromEntries(
        err.validation.map((v) => [v.instancePath.slice(1).replaceAll('/', '.'), v.message ?? 'Not valid.']),
      )
      return res.status(400).send(body('invalid_input', 'Check the information.', fields))
    }
    const status = err.statusCode ?? 500
    if (status === 413) return res.status(413).send(body('too_large', 'It is too big.'))
    if (status === 415) return res.status(415).send(body('invalid_photo', 'Use a photo in JPEG, PNG or WebP.'))
    if (status === 429) return res.status(429).send(body('too_many_requests', 'Too many requests. Wait a moment.'))
    if (status < 500) return res.status(status).send(body('invalid_input', "The request isn't valid."))
    req.log.error({ err }, 'Unexpected error')
    return res.status(500).send(body('internal_error', 'Something went wrong. Try again.'))
  })
  app.setNotFoundHandler((_req, res) => res.status(404).send(body('not_found', "This route doesn't exist.")))
}
