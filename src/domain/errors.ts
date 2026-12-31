export type ErrorCode =
  | 'invalid_input'
  | 'past_date'
  | 'unauthenticated'
  | 'invalid_code'
  | 'code_required'
  | 'feature_off'
  | 'invalid_photo'
  | 'too_large'
  | 'too_many_photos'
  | 'storage_failed'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'not_a_task'
  | 'too_many_requests'
  | 'email_not_sent'

/** An expected error, with a message that can be shown to people as is. */
export class AppError extends Error {
  readonly code: ErrorCode
  readonly fields: Record<string, string> | undefined

  constructor(code: ErrorCode, message: string, fields?: Record<string, string>) {
    super(message)
    this.code = code
    this.fields = fields
  }
}
