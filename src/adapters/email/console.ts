import type { EmailSender } from '../../application/ports.ts'

/** Development only: prints the code in the terminal instead of sending it. */
export class ConsoleEmail implements EmailSender {
  async sendCode(email: string, code: string): Promise<void> {
    console.log(`\n  Login code for ${email}: ${code}\n`)
  }
}
