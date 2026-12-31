import { type Action, rolesThatCan, rolesThatWrite, sharedKinds } from '../../domain/permissions.ts'
import type { Employee } from '../../domain/company.ts'
import { Prisma } from '../../generated/prisma/client.ts'

/*
 * Who can do what, inside the queries: leaving a space, losing a role or the end
 * of a shared time work at once, and nothing that can't be seen leaves the
 * database, not even to be counted. Every query of memories uses one of these.
 * A test checks it.
 *
 * What everyone in a company can see, if it is about a customer, is only for those
 * who can see that customer: `sees_all`, or who looks after them.
 */

/** For Prisma: the memories that the person can see, in all their spaces or in one. */
export const visibleTo = (userId: string, now: Date, spaceId?: string) =>
  ({
    AND: [
      { ...(spaceId !== undefined && { spaceId }), space: { members: { some: { userId } } } },
      {
        OR: [
          { userId },
          {
            AND: [
              { OR: [{ sharedUntil: null }, { sharedUntil: { gt: now } }] },
              { OR: [{ visibility: 'space', OR: aboutTheirs(userId) }, { visibility: 'selected', shares: { some: { userId } } }] },
            ],
          },
        ],
      },
    ],
  }) satisfies Prisma.MemoryWhereInput

const aboutTheirs = (userId: string) => [
  { customerId: null },
  { customer: { responsibleId: userId } },
  { space: { members: { some: { userId, seesAll: true } } } },
] satisfies Prisma.MemoryWhereInput[]

/** The same in SQL, for the memories called `m`. */
export const isVisible = (userId: string, now: Date): Prisma.Sql => Prisma.sql`(
  EXISTS (SELECT 1 FROM memberships ms WHERE ms.space_id = m.space_id AND ms.user_id = ${userId}::uuid)
  AND (
    m.user_id = ${userId}::uuid
    OR (m.shared_until IS NULL OR m.shared_until > ${now}::timestamptz) AND (
      m.visibility = 'space' AND (
        m.customer_id IS NULL
        OR EXISTS (SELECT 1 FROM memberships ms WHERE ms.space_id = m.space_id AND ms.user_id = ${userId}::uuid AND ms.sees_all)
        OR EXISTS (SELECT 1 FROM customers cu WHERE cu.id = m.customer_id AND cu.responsible_id = ${userId}::uuid)
      )
      OR m.visibility = 'selected' AND EXISTS (
        SELECT 1 FROM memory_shares sh WHERE sh.memory_id = m.id AND sh.user_id = ${userId}::uuid
      )
    )
  )
)`

/** The same for each member, in a query with `memberships` called `ms` joined by their space. */
export const seenByMember = (now: Date): Prisma.Sql => Prisma.sql`(
  m.user_id = ms.user_id
  OR (m.shared_until IS NULL OR m.shared_until > ${now}::timestamptz) AND (
    m.visibility = 'space' AND (
      m.customer_id IS NULL OR ms.sees_all
      OR EXISTS (SELECT 1 FROM customers cu WHERE cu.id = m.customer_id AND cu.responsible_id = ms.user_id)
    )
    OR m.visibility = 'selected' AND EXISTS (SELECT 1 FROM memory_shares sh WHERE sh.memory_id = m.id AND sh.user_id = ms.user_id)
  )
)`

/** Those that the person can see and also change, for the memories called `m`. */
export function allows(action: Action, userId: string, now: Date): Prisma.Sql {
  const cases = sharedKinds.flatMap((kind) =>
    [true, false].map(
      (isTheirs) => Prisma.sql`(s.kind = ${kind} AND (m.user_id = ${userId}::uuid) = ${isTheirs}::boolean
        AND ms.role = ANY (${rolesThatCan(action, kind, isTheirs)}::text[]))`,
    ),
  )
  return Prisma.sql`(${isVisible(userId, now)} AND EXISTS (
    SELECT 1 FROM memberships ms JOIN spaces s ON s.id = ms.space_id
    WHERE ms.space_id = m.space_id AND ms.user_id = ${userId}::uuid
      AND (s.kind = 'personal' OR ${Prisma.join(cases, ' OR ')})
  ))`
}

/** Whether the person can save memories in that space. */
export const canSaveIn = (spaceId: string, userId: string): Prisma.Sql => {
  const cases = sharedKinds.map((kind) => Prisma.sql`(s.kind = ${kind} AND ms.role = ANY (${rolesThatWrite(kind)}::text[]))`)
  return Prisma.sql`EXISTS (
    SELECT 1 FROM memberships ms JOIN spaces s ON s.id = ms.space_id
    WHERE ms.space_id = ${spaceId}::uuid AND ms.user_id = ${userId}::uuid
      AND (s.kind = 'personal' OR ${Prisma.join(cases, ' OR ')})
  )`
}

/**
 * For Prisma: the customers that an employee can see. Who can't see them all, only
 * those they look after. Every query of customers, their messages and their orders uses it.
 */
export const customersOf = ({ userId, spaceId, can }: Employee) =>
  ({
    spaceId,
    space: { kind: 'organization', members: { some: { userId } } },
    ...(!can.has('see_all') && { responsibleId: userId }),
  }) satisfies Prisma.CustomerWhereInput
