import { createTransport, type Transporter } from 'nodemailer'
import type { EmailSender } from '../../application/ports.ts'

export class SmtpEmail implements EmailSender {
  private readonly transport: Transporter
  private readonly from: string

  constructor(url: string, from: string) {
    this.transport = createTransport(url)
    this.from = from
  }

  async sendCode(email: string, code: string, minutes: number): Promise<void> {
    const message = {
      from: this.from,
      to: email,
      subject: `${code} is your Recuerda code`,
      text: `Your code to sign in to Recuerda is ${code}.\n\nIt expires in ${minutes} minutes. If you didn't ask for it, ignore this email.`,
    }
    try {
      await this.transport.sendMail(message)
    } catch (err) {
      // The original error contains the person's address, and it would be logged.
      const { code, responseCode } = err as { code?: string; responseCode?: number }
      throw new Error(`The SMTP server failed: ${code ?? 'unknown'} ${responseCode ?? ''}`.trim())
    }
  }
}
