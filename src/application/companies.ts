import { type Company, type CompanySettings, type Department, type Employee, need, type PermissionTable, permissionsOf } from '../domain/company.ts'
import type { Product } from '../domain/customer.ts'
import { AppError } from '../domain/errors.ts'
import { canManage } from '../domain/permissions.ts'
import { isTimeZone } from '../domain/zones.ts'
import type { Flags } from './flags.ts'
import type { Clock, CompanyRepository, Written } from './ports.ts'
import type { Spaces } from './spaces.ts'

export interface AtWork {
  who: Employee
  company: Company
}

/** The companies: how each one works, its departments and what it sells. */
export class Companies {
  constructor(
    private readonly spaces: Spaces,
    private readonly repository: CompanyRepository,
    private readonly flags: Pick<Flags, 'isOn'>,
    private readonly clock: Clock = () => new Date(),
  ) {}

  /** What they can do is read each time, so that a change works at once. */
  async enter(userId: string, spaceId: string): Promise<AtWork> {
    const { space } = await this.spaces.enter(userId, spaceId)
    if (space.kind !== 'organization') throw new AppError('not_found', "We couldn't find that company.")
    if (!(await this.flags.isOn('companies'))) throw new AppError('feature_off', 'Companies are not available right now.')
    const company = await this.repository.get(spaceId)
    return { company, who: { userId, spaceId, role: space.role, can: new Set(permissionsOf(space.role, company.permissions)) } }
  }

  async change(userId: string, spaceId: string, { settings, permissions }: { settings?: Partial<CompanySettings> | undefined; permissions?: Partial<PermissionTable> | undefined }): Promise<AtWork> {
    const { company } = await this.manage(userId, spaceId)
    if (settings) {
      if (settings.timeZone && !isTimeZone(settings.timeZone)) throw new AppError('invalid_input', "We don't know that time zone.", { timeZone: 'Use one such as America/La_Paz.' })
      await this.repository.saveSettings(spaceId, { ...company.settings, ...settings })
    }
    if (permissions) await this.repository.savePermissions(spaceId, { ...company.permissions, ...permissions })
    return this.enter(userId, spaceId)
  }

  async saveDepartment(userId: string, spaceId: string, department: Department): Promise<void> {
    await this.manage(userId, spaceId)
    if (!(await this.repository.saveDepartment(spaceId, department))) throw taken()
  }

  /** Its people stay in the company, without a department. */
  async removeDepartment(userId: string, spaceId: string, id: string): Promise<void> {
    await this.manage(userId, spaceId)
    await this.repository.removeDepartment(spaceId, id)
  }

  /** Also those that are no longer sold. */
  async products(userId: string, spaceId: string): Promise<Product[]> {
    await this.enter(userId, spaceId)
    return this.repository.products(spaceId)
  }

  async saveProduct(
    userId: string, spaceId: string,
    { archived, seenAt, ...product }: Pick<Product, 'id' | 'name' | 'unitPrice' | 'currency'> & { archived: boolean; seenAt: Date | null },
  ): Promise<Product> {
    const { who } = await this.enter(userId, spaceId)
    need(who, 'products')
    const now = after(seenAt, this.clock())
    checkWritten(await this.repository.saveProduct(spaceId, { ...product, archivedAt: archived ? now : null, updatedAt: now }, seenAt))
    const saved = (await this.repository.products(spaceId)).find(({ id }) => id === product.id)
    if (!saved) throw taken()
    return saved
  }

  private async manage(userId: string, spaceId: string): Promise<AtWork> {
    const at = await this.enter(userId, spaceId)
    if (!canManage({ id: spaceId, kind: 'organization', name: null, role: at.who.role })) throw new AppError('forbidden', "You can't change how this company works.")
    return at
  }
}

/** One that was there already is the same try arriving twice. */
export function checkWritten(written: Written): void {
  if (written === 'changed') throw new AppError('conflict', 'It changed on another device. Open it again.')
}
/** Always later than what was seen, so that whoever still sees that is refused. */
export const after = (seenAt: Date | null, now: Date): Date => new Date(Math.max(now.getTime(), (seenAt?.getTime() ?? 0) + 1))

export const taken = () => new AppError('conflict', 'That identifier is already in use.')
