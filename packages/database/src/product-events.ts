import { randomUUID } from 'node:crypto'

import type { DatabaseClient } from './client.js'
import { Prisma } from './generated/prisma/client.js'

type EventDatabase = DatabaseClient | Prisma.TransactionClient

export interface ProductEventRecord {
  id?: string
  eventName: string
  anonymousId?: string
  userId?: string
  planId?: string
  taskId?: string
  appVersion: string
  occurredAt?: Date
  deduplicationKey?: string
  attributes?: Prisma.JsonObject
}

export async function recordProductEvent(
  database: EventDatabase,
  input: ProductEventRecord,
): Promise<boolean> {
  const result = await database.productEvent.createMany({
    data: {
      id: input.id ?? randomUUID(),
      eventName: input.eventName,
      anonymousId: input.anonymousId ?? null,
      userId: input.userId ?? null,
      planId: input.planId ?? null,
      taskId: input.taskId ?? null,
      appVersion: input.appVersion,
      ...(input.occurredAt ? { occurredAt: input.occurredAt } : {}),
      deduplicationKey: input.deduplicationKey ?? null,
      attributes: input.attributes ?? {},
    },
    skipDuplicates: true,
  })
  return result.count === 1
}

export async function linkAnalyticsIdentity(
  database: EventDatabase,
  anonymousId: string,
  userId: string,
  linkedAt: Date = new Date(),
): Promise<boolean> {
  const result = await database.analyticsIdentityLink.createMany({
    data: { anonymousId, userId, linkedAt },
    skipDuplicates: true,
  })
  if (result.count === 1) return true
  const existing = await database.analyticsIdentityLink.findUnique({
    where: { anonymousId },
    select: { userId: true },
  })
  return existing?.userId === userId
}
