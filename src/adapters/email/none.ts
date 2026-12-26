import type { EmailSender } from '../../application/ports.ts'

/** For servers that can't send email. Signing in then needs the emailVerification flag off. */
export class NoEmail implements EmailSender {
  async sendCode(): Promise<void> {
    throw new Error('EMAIL is "none": turn off the emailVerification flag, or set up an email server')
  }
}
