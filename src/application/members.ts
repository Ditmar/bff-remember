import { randomUUID } from 'node:crypto'
import { AppError } from '../domain/errors.ts'
import { changeRole, type Group, INVITATION_DAYS, type Invitation, invite, MAX_HOUSEHOLDS, type Member, remove } from '../domain/member.ts'
import { canManage, type SharedKind } from '../domain/permissions.ts'
import type { Role, Space } from '../domain/space.ts'
import type { Flags } from './flags.ts'
import type { Clock, Identity, MemberRepository, ReceivedInvitation } from './ports.ts'
import type { Spaces } from './spaces.ts'

const DAY = 86_400_000

/** Who is in each household or organization, and how they get in and out. */
export class Members {
  constructor(
    private readonly spaces: Spaces,
    private readonly repository: MemberRepository,
    private readonly flags: Pick<Flags, 'isOn'>,
    /** Signals that notes changed. */
    private readonly notify: () => void = () => {},
    private readonly clock: Clock = () => new Date(),
  ) {}

  /** With an `id` made by the app, trying again makes only one. */
  async create({ id: userId }: Identity, { id = randomUUID(), kind, name, memberName }: { id?: string | undefined; kind: SharedKind; name: string; memberName: string | null }): Promise<Space> {
    await this.checkOn(kind)
    const mine = await this.spaces.list(userId)
    const existing = mine.find((space) => space.id === id)
    if (existing) return existing
    await this.checkVerified(userId)
    if (mine.filter((space) => space.kind === kind && space.role === 'owner').length >= MAX_HOUSEHOLDS) {
      throw new AppError('conflict', `You can have up to ${MAX_HOUSEHOLDS}.`)
    }
    if (!(await this.repository.create({ id, kind, name }, { userId, name: memberName }, this.clock()))) {
      throw new AppError('conflict', 'That identifier is already in use.')
    }
    return { id, kind, name, role: 'owner' }
  }

  /** The invitations are only for those who can invite. */
  async see(userId: string, spaceId: string): Promise<{ space: Space } & Group> {
    const { space } = await this.spaces.enter(userId, spaceId)
    const { members, invitations } = await this.repository.group(spaceId, this.clock())
    return { space, members, invitations: canManage(space) ? invitations : [] }
  }

  async rename(userId: string, spaceId: string, name: string): Promise<void> {
    await this.change(userId, spaceId, (space) => {
      if (!canManage(space)) throw new AppError('forbidden', "You can't change this space.")
      return [{ do: 'rename', name }]
    })
  }

  async edit(userId: string, spaceId: string, memberId: string, { role, name, departmentId }: { role?: Role | undefined; name?: string | null | undefined; departmentId?: string | null | undefined }): Promise<void> {
    await this.change(userId, spaceId, (space, group) => {
      if (name !== undefined && memberId !== userId) throw new AppError('forbidden', 'Each person chooses their own name.')
      if (departmentId !== undefined && !canManage(space)) throw new AppError('forbidden', "You can't change what others do here.")
      return [
        ...(departmentId === undefined ? [] : [{ do: 'setDepartment' as const, userId: memberId, departmentId }]),
        ...(role === undefined ? [] : changeRole(space, group, memberId, role)),
        ...(name === undefined ? [] : [{ do: 'setName' as const, userId, name }]),
      ]
    })
  }

  /**
   * Also to leave. What they shared with everyone stays. What was private, for some
   * people or for some time goes back to their personal space.
   */
  async remove(userId: string, spaceId: string, memberId: string): Promise<void> {
    await this.change(userId, spaceId, (space, group) => remove(space, group, userId, memberId))
    this.notify()
  }

  async invite(userId: string, spaceId: string, { email, role }: { email: string; role: Role }): Promise<Invitation> {
    const { space } = await this.spaces.enter(userId, spaceId)
    if (space.kind !== 'personal') await this.checkOn(space.kind)
    const invitation = { id: randomUUID(), email, role, expiresAt: new Date(this.clock().getTime() + INVITATION_DAYS * DAY) }
    await this.change(userId, spaceId, (now, group) => invite(now, group, invitation, userId))
    return invitation
  }

  async uninvite(userId: string, spaceId: string, id: string): Promise<void> {
    await this.change(userId, spaceId, (space) => {
      if (!canManage(space)) throw new AppError('forbidden', "You can't change the invitations of this space.")
      return [{ do: 'uninvite', id }]
    })
  }

  /** Nothing for an email that nobody proved to own: anyone could have written it. */
  async received({ id, email }: Identity): Promise<{ items: ReceivedInvitation[]; verified: boolean }> {
    const verified = await this.repository.isVerified(id)
    return { verified, items: verified ? await this.repository.received(email, this.clock()) : [] }
  }

  async accept(identity: Identity, id: string, name: string | null): Promise<Space> {
    const { spaceId, kind } = await this.find(identity, id)
    await this.checkOn(kind)
    await this.repository.change(spaceId, this.clock(), ({ members, invitations }) => {
      const invitation = invitations.find((one) => one.id === id)
      if (!invitation) throw notInvited()
      const isHere = members.some(({ userId }) => userId === identity.id)
      return [
        ...(isHere ? [] : [{ do: 'join' as const, member: { userId: identity.id, name, role: invitation.role, departmentId: null } }]),
        { do: 'uninvite', id },
      ]
    })
    return (await this.spaces.enter(identity.id, spaceId)).space
  }

  async decline(identity: Identity, id: string): Promise<void> {
    const { spaceId } = await this.find(identity, id)
    await this.repository.change(spaceId, this.clock(), () => [{ do: 'uninvite', id }])
  }

  private async find(identity: Identity, id: string): Promise<ReceivedInvitation> {
    await this.checkVerified(identity.id)
    const found = (await this.repository.received(identity.email, this.clock())).find((one) => one.id === id)
    if (!found) throw notInvited()
    return found
  }

  /** The role of who asks is read again there, where nobody else is changing it. */
  private async change(userId: string, spaceId: string, decide: (space: Space, group: Group) => ReturnType<typeof invite>): Promise<void> {
    const { space } = await this.spaces.enter(userId, spaceId)
    await this.repository.change(spaceId, this.clock(), (group) => {
      const me = group.members.find((member: Member) => member.userId === userId)
      if (!me) throw new AppError('not_found', "We couldn't find that space.")
      return decide({ ...space, role: me.role }, group)
    })
  }

  private async checkOn(kind: SharedKind): Promise<void> {
    if (!(await this.flags.isOn(kind === 'household' ? 'households' : 'companies'))) throw new AppError('feature_off', 'This is not available right now.')
  }

  private async checkVerified(userId: string): Promise<void> {
    if (!(await this.repository.isVerified(userId))) {
      throw new AppError('email_not_verified', 'To share, sign in again with a code sent to your email.')
    }
  }
}

const notInvited = () => new AppError('not_found', 'That invitation is not there any more. Ask for another one.')
