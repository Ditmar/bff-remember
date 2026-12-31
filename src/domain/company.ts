import { AppError } from './errors.ts'
import type { Role } from './space.ts'

/**
 * What can be done in a company besides its memories, whose rules are in permissions.ts.
 * `see_all`: customers and orders that others look after. `confirm`: say that
 * something was sold, delivered or paid.
 */
export const companyPermissions = ['see_all', 'sell', 'confirm', 'products', 'reports', 'delete'] as const
export type CompanyPermission = (typeof companyPermissions)[number]

/** Those whose permissions the company can change. The owners and administrators can always do everything. */
export const configurableRoles = ['manager', 'supervisor', 'member', 'seller', 'viewer'] as const satisfies Role[]
export type ConfigurableRole = (typeof configurableRoles)[number]
export type PermissionTable = Record<ConfigurableRole, CompanyPermission[]>

export const defaultPermissions: PermissionTable = {
  manager: [...companyPermissions],
  supervisor: ['see_all', 'sell', 'confirm', 'reports'],
  member: ['see_all', 'sell'],
  seller: ['sell', 'confirm'],
  viewer: ['see_all'],
}

/** What changes from one trade to another. There is one program for all of them. */
export interface CompanySettings {
  /** Three letters, such as BOB. */
  currency: string
  timeZone: string
  /** Two letters, such as BO: to read the phones that are written without a country. */
  region: string
  /** What this trade writes down of each order, such as the plate of a car or the size. */
  fields: string[]
  /** After how long something needs attention. */
  unansweredHours: number
  quoteDays: number
  deliveryDays: number
  silentDays: number
}

export const defaultSettings: CompanySettings = {
  currency: 'BOB', timeZone: 'America/La_Paz', region: 'BO', fields: [], unansweredHours: 24, quoteDays: 3, deliveryDays: 2, silentDays: 30,
}

export interface Department {
  id: string
  name: string
}

export interface Company {
  settings: CompanySettings
  permissions: PermissionTable
  departments: Department[]
}

const isConfigurable = (role: Role): role is ConfigurableRole => (configurableRoles as readonly Role[]).includes(role)

export const permissionsOf = (role: Role, table: PermissionTable): CompanyPermission[] =>
  isConfigurable(role) ? table[role] : [...companyPermissions]

/** Someone in their company, with what they can do now. */
export interface Employee {
  userId: string
  spaceId: string
  role: Role
  can: ReadonlySet<CompanyPermission>
}

export function need({ can }: Employee, permission: CompanyPermission): void {
  if (!can.has(permission)) throw new AppError('forbidden', "You can't do that in this company.")
}
