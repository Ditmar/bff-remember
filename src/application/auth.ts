import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { AppError } from '../domain/errors.ts'
import type { Flags } from './flags.ts'
import type {
  Clock,
  EmailSender,
  Identity,
  IdentityProvider,
  IdentityRepository,
  Logger,
  NewSession,
  User,
} from './ports.ts'

const SECOND = 1000
const MINUTE = 60 * SECOND
const DAY = 24 * 60 * MINUTE

const CODE_MINUTES = 10
const CODE_ATTEMPTS = 5
/*
 * The tight limits are per requester, so a stranger can't use up the codes of
 * someone whose email they know. The limit per email stops mail floods.
 */
const CODE_LIMITS = { cooldown: 60 * SECOND, perRequesterAndHour: 5, perEmailAndHour: 20 }
const ACCESS_LIFETIME = 15 * MINUTE
const SESSION_LIFETIME = 90 * DAY
/** If the response to a refresh is lost, the previous token still works this long. */
const ROTATION_GRACE = 60 * SECOND

export interface Tokens {
  accessToken: string
  refreshToken: string
  /** Lifetime of the access token, in seconds. */
  expiresIn: number
  user: User
}

export class Auth implements IdentityProvider {
  constructor(
    private readonly repository: IdentityRepository,
    private readonly email: EmailSender,
    private readonly secret: string,
    private readonly flags: Flags,
    private readonly logger: Logger,
    private readonly clock: Clock = () => new Date(),
  ) {}

  /** Only whoever gets the returned `codeId` can try the code. */
  async requestCode(email: string, ip: string): Promise<{ codeId: string; expiresIn: number; resendIn: number }> {
    const now = this.clock()
    const code = randomInt(0, 1_000_000).toString().padStart(6, '0')
    const id = randomUUID()
    const stored = {
      id,
      email,
      hash: this.keyedHash(`${id}:${code}`),
      requester: this.keyedHash(ip),
      expiresAt: new Date(now.getTime() + CODE_MINUTES * MINUTE),
      createdAt: now,
    }
    if (!(await this.repository.saveCode(stored, CODE_LIMITS))) {
      throw new AppError('too_many_requests', 'Wait a moment before asking for another code.')
    }
    try {
      await this.email.sendCode(email, code, CODE_MINUTES)
    } catch (err) {
      this.logger.error({ err }, 'Could not send the login code')
      await this.repository.deleteCode(id)
      throw new AppError('email_not_sent', "We couldn't send the code. Try again.")
    }
    return { codeId: id, expiresIn: CODE_MINUTES * 60, resendIn: CODE_LIMITS.cooldown / SECOND }
  }

  async signIn(codeId: string, code: string): Promise<Tokens> {
    const now = this.clock()
    const stored = await this.repository.attemptCode(codeId, now, CODE_ATTEMPTS)
    const valid =
      stored !== null &&
      safeEqual(stored.hash, this.keyedHash(`${codeId}:${code}`)) &&
      (await this.repository.useCode(codeId, now))
    if (!valid) throw new AppError('invalid_code', "That code isn't right or has expired.")

    return this.openSession(await this.repository.ensureVerifiedUser(stored.email, now), now)
  }

  /**
   * Only while the emailVerification flag is off. An account whose email was
   * verified still needs a code: turning the flag off must not open it to anyone.
   */
  async signInWithoutCode(email: string): Promise<Tokens> {
    const user = (await this.flags.isOn('emailVerification')) ? null : await this.repository.ensureUnverifiedUser(email)
    if (!user) throw new AppError('code_required', 'Sign in with a code sent to your email.')
    return this.openSession(user, this.clock())
  }

  async refresh(refreshToken: string): Promise<Tokens> {
    const now = this.clock()
    const { session, tokens } = newSession(now)
    const graceSince = new Date(now.getTime() - ROTATION_GRACE)
    const user = await this.repository.rotateSession(hashToken(refreshToken), session, now, graceSince)
    if (!user) throw new AppError('unauthenticated', 'Your session has ended. Sign in again.')
    return { ...tokens, user }
  }

  identify(accessToken: string): Promise<Identity | null> {
    return this.repository.findSession(hashToken(accessToken), this.clock())
  }

  signOut(sessionId: string): Promise<void> {
    return this.repository.deleteSession(sessionId)
  }

  /** Deletes the account with all its memories and sessions. */
  async deleteAccount(userId: string): Promise<void> {
    if (await this.repository.isLastOwner(userId)) {
      throw new AppError('conflict', 'Make someone else the owner of your organization first.')
    }
    return this.repository.deleteUser(userId)
  }

  private async openSession(user: User, now: Date): Promise<Tokens> {
    const { session, tokens } = newSession(now)
    await this.repository.createSession(user.id, session)
    return { ...tokens, user }
  }

  /** Keyed: six digits, or an IP, are guessed in no time from a plain hash. */
  private keyedHash(value: string): string {
    return createHmac('sha256', this.secret).update(value).digest('hex')
  }
}

function newSession(now: Date): { session: NewSession; tokens: Omit<Tokens, 'user'> } {
  const accessToken = randomBytes(32).toString('base64url')
  const refreshToken = randomBytes(32).toString('base64url')
  return {
    session: {
      accessHash: hashToken(accessToken),
      accessExpiresAt: new Date(now.getTime() + ACCESS_LIFETIME),
      refreshHash: hashToken(refreshToken),
      expiresAt: new Date(now.getTime() + SESSION_LIFETIME),
    },
    tokens: { accessToken, refreshToken, expiresIn: ACCESS_LIFETIME / SECOND },
  }
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}
