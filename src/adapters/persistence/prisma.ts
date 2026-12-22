import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../../generated/prisma/client.ts'

export type { PrismaClient }

export function connect(url: string): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString: url,
      max: 10,
      connectionTimeoutMillis: 5_000,
      // The adapter assumes UTC when it reads and writes dates.
      options: '-c timezone=UTC',
    }),
  })
}
