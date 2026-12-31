/** Where memories are. Nothing goes from one space to another by itself. */
export interface Space {
  id: string
  kind: SpaceKind
  /** Null for the personal one: the app writes it in its language. */
  name: string | null
  /** What the person who asks can do in it. */
  role: Role
}

export type SpaceKind = 'personal' | 'household' | 'organization'

export type Role = 'owner' | 'admin' | 'manager' | 'supervisor' | 'member' | 'seller' | 'viewer'

/** Everyone has one, with their own id. */
export const personalSpaceOf = (userId: string): string => userId
