import { AppError } from './errors.ts'
import { canManage, rolesOf, type SharedKind } from './permissions.ts'
import type { Role, Space } from './space.ts'

export interface Member {
  userId: string
  email: string
  /** What the others call them. Null if nobody said it. */
  name: string | null
  role: Role
  /** Of the company. */
  departmentId: string | null
}

/** Whoever signs in with that email can take it. */
export interface Invitation {
  id: string
  email: string
  role: Role
  expiresAt: Date
}

/** What there is in a space at one moment. */
export interface Group {
  members: Member[]
  /** Those that have not expired. */
  invitations: Invitation[]
}

export type GroupChange =
  | { do: 'rename'; name: string }
  | { do: 'setRole'; userId: string; role: Role }
  | { do: 'setName'; userId: string; name: string | null }
  | { do: 'setDepartment'; userId: string; departmentId: string | null }
  | { do: 'join'; member: Omit<Member, 'email'> }
  | { do: 'remove'; userId: string }
  | { do: 'invite'; invitation: Invitation; by: string }
  | { do: 'uninvite'; id: string }

export const MAX_MEMBERS = 50
export const MAX_HOUSEHOLDS = 10
export const INVITATION_DAYS = 7

const forbidden = (message: string) => new AppError('forbidden', message)
const above: Role[] = ['owner', 'admin']

/** The owner can do everything. An administrator, only with those below. */
const reaches = (space: Space, role: Role): boolean => space.role === 'owner' || (canManage(space) && !above.includes(role))

function roleOf(space: Space, role: Role): Role {
  if (space.kind === 'personal') throw forbidden('Nobody else is in your personal space.')
  if (!rolesOf[space.kind satisfies SharedKind].includes(role)) throw new AppError('invalid_input', 'That role is not of this space.')
  if (!reaches(space, role)) throw forbidden("You can't give that role.")
  return role
}

/** `space`: as the person who asks sees it, with their role. */
export function invite(space: Space, { members, invitations }: Group, invitation: Invitation, by: string): GroupChange[] {
  if (!canManage(space)) throw forbidden("You can't invite people to this space.")
  roleOf(space, invitation.role)
  if (invitation.role === 'owner') throw new AppError('invalid_input', 'Invite them first, and make them an owner later.')
  if (members.some(({ email }) => email === invitation.email)) throw new AppError('conflict', 'That person is already here.')
  const others = invitations.filter(({ email }) => email !== invitation.email)
  if (members.length + others.length >= MAX_MEMBERS) throw new AppError('conflict', `Up to ${MAX_MEMBERS} people can be here.`)
  // Inviting again starts over.
  return [{ do: 'invite', invitation, by }]
}

export function changeRole(space: Space, { members }: Group, userId: string, role: Role): GroupChange[] {
  const member = find(members, userId)
  if (!canManage(space)) throw forbidden("You can't change what others do here.")
  if (member.role === role) return []
  if (!reaches(space, member.role)) throw forbidden("You can't change that person.")
  roleOf(space, role)
  if (isLastOwner(members, member)) throw new AppError('conflict', 'Make someone else an owner first.')
  return [{ do: 'setRole', userId, role }]
}

/** Leaving is always possible, except for the last owner of an organization with more people. */
export function remove(space: Space, { members }: Group, by: string, userId: string): GroupChange[] {
  const member = find(members, userId)
  if (by !== userId && !(canManage(space) && reaches(space, member.role))) throw forbidden("You can't remove that person.")
  if (space.kind === 'organization' && members.length > 1 && isLastOwner(members, member)) {
    throw new AppError('conflict', 'Make someone else an owner first.')
  }
  return [{ do: 'remove', userId }]
}

const isLastOwner = (members: Member[], { userId, role }: Member): boolean =>
  role === 'owner' && !members.some((other) => other.role === 'owner' && other.userId !== userId)

function find(members: Member[], userId: string): Member {
  const member = members.find((one) => one.userId === userId)
  if (!member) throw new AppError('not_found', "We couldn't find that person here.")
  return member
}
