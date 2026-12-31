import type { CompanyRepository } from '../../application/ports.ts'
import { type CompanySettings, defaultPermissions, defaultSettings, type PermissionTable } from '../../domain/company.ts'
import type { Product } from '../../domain/customer.ts'
import { trimmed } from '../../domain/money.ts'
import type { Prisma } from '../../generated/prisma/client.ts'
import type { PrismaClient } from './prisma.ts'

export class PrismaCompanies implements CompanyRepository {
  constructor(private readonly db: PrismaClient) {}

  async get(...[spaceId]: Parameters<CompanyRepository['get']>) {
    const [row, departments] = await Promise.all([
      this.db.company.findUnique({ where: { spaceId } }),
      this.db.department.findMany({ where: { spaceId }, select: { id: true, name: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }] }),
    ])
    return {
      settings: { ...defaultSettings, ...(row?.settings as Partial<CompanySettings> | undefined) },
      permissions: { ...defaultPermissions, ...(row?.permissions as Partial<PermissionTable> | undefined) },
      departments,
    }
  }

  async saveSettings(spaceId: string, value: CompanySettings): Promise<void> {
    const settings = { ...value }
    await this.db.company.upsert({ where: { spaceId }, create: { spaceId, settings }, update: { settings } })
  }

  async savePermissions(spaceId: string, value: PermissionTable): Promise<void> {
    const permissions = { ...value }
    await this.db.company.upsert({ where: { spaceId }, create: { spaceId, permissions }, update: { permissions } })
  }

  async saveDepartment(...[spaceId, { id, name }]: Parameters<CompanyRepository['saveDepartment']>): Promise<boolean> {
    const { count } = await this.db.department.updateMany({ where: { id, spaceId }, data: { name } })
    return count > 0 || (await this.db.department.createMany({ data: { id, spaceId, name }, skipDuplicates: true })).count > 0
  }

  async removeDepartment(spaceId: string, id: string): Promise<void> {
    await this.db.department.deleteMany({ where: { id, spaceId } })
  }

  async products(spaceId: string): Promise<Product[]> {
    const rows = await this.db.product.findMany({ where: { spaceId }, orderBy: [{ name: 'asc' }, { id: 'asc' }] })
    return rows.map(({ id, name, unitPrice, currency, archivedAt, updatedAt }) => ({ id, name, unitPrice: amountOf(unitPrice), currency, archivedAt, updatedAt }))
  }

  async saveProduct(...[spaceId, product, seenAt]: Parameters<CompanyRepository['saveProduct']>) {
    if (!seenAt) {
      const { count } = await this.db.product.createMany({ data: { ...product, spaceId, createdAt: product.updatedAt }, skipDuplicates: true })
      return count ? 'saved' as const : 'exists' as const
    }
    const { id, ...data } = product
    const { count } = await this.db.product.updateMany({ where: { id, spaceId, updatedAt: seenAt }, data })
    return count ? 'saved' as const : 'changed' as const
  }
}

export const amountOf = (amount: Prisma.Decimal | null): string | null => amount && trimmed(amount.toFixed())
