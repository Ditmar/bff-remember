import type { Role, Space, SpaceKind } from './space.ts'

/** What can be done with a memory that the person can already see. */
export type Action = 'edit' | 'complete' | 'delete'

/** Who can see a memory of a household or an organization, besides who wrote it. */
export interface Audience {
  /** `private`: nobody else, not even the owner of the space. */
  visibility: Visibility
  /** Only with `selected`. */
  with: string[]
  /** From then on, only who wrote it. Null: always. */
  until: Date | null
}

export type Visibility = 'space' | 'selected' | 'private'

export const EVERYONE: Audience = { visibility: 'space', with: [], until: null }

/** The kinds of space that have more people. */
export type SharedKind = Exclude<SpaceKind, 'personal'>
export const sharedKinds: SharedKind[] = ['household', 'organization']

/** The roles that exist in each kind of space. */
export const rolesOf: Record<SharedKind, Role[]> = {
  household: ['owner', 'admin', 'member', 'viewer'],
  organization: ['owner', 'admin', 'manager', 'supervisor', 'member', 'seller', 'viewer'],
}

/** Those who can write: save memories, and do anything with their own. */
const writers: Record<SharedKind, Role[]> = {
  household: ['owner', 'admin', 'member'],
  organization: ['owner', 'admin', 'manager', 'supervisor', 'member', 'seller'],
}

/** What they can do with those that others wrote and share. */
const others: Record<SharedKind, Record<Action, Role[]>> = {
  household: { edit: writers.household, complete: writers.household, delete: ['owner', 'admin'] },
  organization: {
    edit: ['owner', 'admin', 'manager', 'supervisor'],
    complete: writers.organization,
    delete: ['owner', 'admin', 'manager'],
  },
}

/** Members, their roles and the space itself. */
const managers: Role[] = ['owner', 'admin']

/** The only table of permissions. The database asks it too: see access.ts. */
export function rolesThatCan(action: Action, kind: SharedKind, isTheirs: boolean): Role[] {
  return isTheirs ? writers[kind] : others[kind][action]
}

export function can(action: Action, space: Space, isTheirs: boolean): boolean {
  return space.kind === 'personal' || rolesThatCan(action, space.kind, isTheirs).includes(space.role)
}

export const rolesThatWrite = (kind: SharedKind): Role[] => writers[kind]

export const canWrite = (space: Space): boolean => space.kind === 'personal' || writers[space.kind].includes(space.role)

export const canManage = (space: Space): boolean => space.kind !== 'personal' && managers.includes(space.role)
