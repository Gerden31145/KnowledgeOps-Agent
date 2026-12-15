import 'reflect-metadata'
import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { AppModule } from '../src/app.module.js'
import { API_ENVIRONMENT } from '../src/config/config.module.js'
import { readApiEnvironment } from '../src/config/environment.js'
import { DatabaseService } from '../src/database/database.service.js'
import { hashToken, opaqueToken } from '../src/identity/auth-http.js'
import { LearningGoalRepository } from '../src/learning-goals/learning-goal.repository.js'

const environment = readApiEnvironment({
  ...process.env,
  NODE_ENV: 'test',
  APP_VERSION: 'v02-integration',
  WEB_ORIGIN: 'http://127.0.0.1:3000',
  GITHUB_APP_CLIENT_ID: 'test-client',
  GITHUB_APP_CLIENT_SECRET: 'test-secret',
  GITHUB_APP_CALLBACK_URL: 'http://127.0.0.1:4000/auth/github/callback',
})
const database = new DatabaseService(environment.DATABASE_URL)
const userA = randomUUID()
const userB = randomUUID()
const tokenA = opaqueToken()
const tokenB = opaqueToken()
const anonymousIds = new Set<string>()
let app: INestApplication
let baseUrl: string

function cookie(token: string, anonymousId?: string) {
  return [
    `knowledgeops_session=${token}`,
    ...(anonymousId ? [`knowledgeops_anonymous=${anonymousId}`] : []),
  ].join('; ')
}

async function postEvent(
  body: Record<string, unknown>,
  identity?: { token?: string; anonymousId?: string },
) {
  const response = await fetch(`${baseUrl}/product-events`, {
    method: 'POST',
    headers: {
      origin: environment.WEB_ORIGIN,
      'content-type': 'application/json',
      ...(identity ? { cookie: cookie(identity.token ?? '', identity.anonymousId) } : {}),
    },
    body: JSON.stringify(body),
  })
  const setCookie = response.headers.get('set-cookie')
  const anonymousId = setCookie?.match(/knowledgeops_anonymous=([^;]+)/)?.[1]
  if (anonymousId) anonymousIds.add(anonymousId)
  return { response, anonymousId }
}

function goalForm(eventId = randomUUID()) {
  return {
    eventId,
    eventName: 'goal_form_viewed',
    attributes: {
      device: 'desktop',
      entryRoute: '/app/plan',
      referrerOrigin: 'https://example.com',
      draftRestored: false,
    },
  }
}

function goalSubmitted(eventId = randomUUID()) {
  return {
    eventId,
    eventName: 'goal_submitted',
    attributes: {
      device: 'mobile',
      titleLength: 18,
      currentLevelLength: 24,
      weeklyMinutes: 600,
    },
  }
}

async function createReadyTask(userId: string) {
  const goalId = randomUUID()
  const planId = randomUUID()
  const taskId = randomUUID()
  await database.client.learningGoal.create({
    data: {
      id: goalId,
      userId,
      title: 'V02 synthetic private goal',
      currentLevel: 'V02 synthetic private level',
      deadline: new Date('2027-01-30'),
      weeklyMinutes: 600,
      plans: {
        create: {
          id: planId,
          status: 'ACTIVE',
          confirmedAt: new Date(),
          stages: {
            create: {
              title: 'V02 synthetic stage',
              position: 0,
              tasks: {
                create: {
                  id: taskId,
                  title: 'V02 synthetic private course',
                  description: 'Synthetic course description must not enter events.',
                  position: 0,
                  type: 'COURSE',
                  state: 'READY',
                  estimatedMinutes: 30,
                  course: { create: { status: 'READY' } },
                },
              },
            },
          },
        },
      },
    },
  })
  return { goalId, planId, taskId }
}

describe('V02 product events and anonymous identity', () => {
  beforeAll(async () => {
    await database.client.user.createMany({
      data: [
        { id: userA, githubLogin: 'v02-user-a' },
        { id: userB, githubLogin: 'v02-user-b' },
      ],
    })
    await database.client.session.createMany({
      data: [
        { tokenHash: hashToken(tokenA), userId: userA, expiresAt: new Date(Date.now() + 60_000) },
        { tokenHash: hashToken(tokenB), userId: userB, expiresAt: new Date(Date.now() + 60_000) },
      ],
    })
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(API_ENVIRONMENT)
      .useValue(environment)
      .overrideProvider(DatabaseService)
      .useValue(database)
      .compile()
    app = module.createNestApplication({ logger: false })
    app.enableCors({ origin: environment.WEB_ORIGIN, credentials: true })
    await app.listen(0, '127.0.0.1')
    baseUrl = await app.getUrl()
  })

  afterAll(async () => {
    try {
      await database.client.productEvent.deleteMany({
        where: { anonymousId: { in: [...anonymousIds] } },
      })
      await database.client.analyticsIdentityLink.deleteMany({
        where: { anonymousId: { in: [...anonymousIds] } },
      })
      await database.client.user.deleteMany({ where: { id: { in: [userA, userB] } } })
    } finally {
      if (app) await app.close()
      else await database.onApplicationShutdown()
    }
  })

  it('deduplicates transport and first form view without storing goal text or full URLs', async () => {
    const first = goalForm()
    const accepted = await postEvent(first)
    const anonymousId = accepted.anonymousId
    expect(accepted.response.status).toBe(201)
    expect(anonymousId).toMatch(/^[A-Za-z0-9_-]{43}$/)
    if (!anonymousId) throw new Error('Expected an anonymous cookie')
    expect(accepted.response.headers.get('set-cookie')).toContain('HttpOnly')
    expect(accepted.response.headers.get('set-cookie')).toContain('SameSite=Lax')

    const replay = await postEvent(first, { anonymousId })
    expect(await replay.response.json()).toEqual({ eventId: first.eventId })
    await postEvent(goalForm(), { anonymousId })
    expect(
      await database.client.productEvent.count({
        where: { anonymousId, eventName: 'goal_form_viewed' },
      }),
    ).toBe(1)

    const submitted = goalSubmitted()
    await postEvent(submitted, { anonymousId })
    const rows = await database.client.productEvent.findMany({
      where: { anonymousId },
    })
    expect(rows).toHaveLength(2)
    expect(JSON.stringify(rows)).not.toContain('V02 synthetic private goal')
    expect(JSON.stringify(rows)).not.toContain('https://example.com/path?private=query')
  })

  it('derives course ownership and plan IDs, deduplicates refreshes, and isolates users and plans', async () => {
    const first = await createReadyTask(userA)
    const second = await createReadyTask(userA)
    const anonymous = opaqueToken()
    anonymousIds.add(anonymous)
    await database.client.analyticsIdentityLink.create({
      data: { anonymousId: anonymous, userId: userA },
    })
    const viewed = (taskId: string) => ({
      eventId: randomUUID(),
      eventName: 'course_content_viewed',
      taskId,
      attributes: { device: 'desktop' },
    })

    await postEvent(viewed(first.taskId), { token: tokenA, anonymousId: anonymous })
    await postEvent(viewed(first.taskId), { token: tokenA, anonymousId: anonymous })
    await postEvent(viewed(second.taskId), { token: tokenA, anonymousId: anonymous })
    const rows = await database.client.productEvent.findMany({
      where: { userId: userA, eventName: 'course_content_viewed' },
      orderBy: { occurredAt: 'asc' },
    })
    expect(rows).toHaveLength(2)
    expect(rows.map((row) => [row.planId, row.taskId])).toEqual([
      [first.planId, first.taskId],
      [second.planId, second.taskId],
    ])

    const foreign = await postEvent(viewed(first.taskId), { token: tokenB, anonymousId: anonymous })
    expect(foreign.response.status).toBe(404)
    expect(
      await database.client.productEvent.count({ where: { userId: userB, taskId: first.taskId } }),
    ).toBe(0)
  })

  it('never reassigns A anonymous history when the same browser identifies as B', async () => {
    const anonymous = opaqueToken()
    anonymousIds.add(anonymous)
    await database.client.analyticsIdentityLink.create({
      data: { anonymousId: anonymous, userId: userA },
    })
    await postEvent(goalSubmitted(), { anonymousId: anonymous })
    const before = await database.client.productEvent.findMany({
      where: { anonymousId: anonymous },
    })

    const identifiedAsB = await postEvent(goalSubmitted(), {
      token: tokenB,
      anonymousId: anonymous,
    })
    expect(identifiedAsB.response.status).toBe(201)
    expect(identifiedAsB.anonymousId).not.toBe(anonymous)
    const after = await database.client.productEvent.findMany({ where: { anonymousId: anonymous } })
    expect(after).toEqual(before)
    expect(after.every((event) => event.userId === null)).toBe(true)
    expect(
      await database.client.analyticsIdentityLink.findUniqueOrThrow({
        where: { anonymousId: anonymous },
      }),
    ).toMatchObject({ userId: userA })
  })

  it('records goal creation with an internal ID and no learning text', async () => {
    const userId = randomUUID()
    try {
      const goal = await new LearningGoalRepository(database.client, 'v02-integration').create({
        actorUserId: userId,
        actorTimezone: 'Asia/Shanghai',
        input: {
          title: 'Private goal title must not enter product events',
          currentLevel: 'Private current level must not enter product events',
          deadline: '2027-01-30',
          weeklyMinutes: 600,
        },
        createdAt: new Date(),
      })
      const event = await database.client.productEvent.findUniqueOrThrow({
        where: { deduplicationKey: `learning-goal-created:${goal.id}` },
      })
      expect(event).toMatchObject({
        eventName: 'learning_goal_created',
        userId,
        appVersion: 'v02-integration',
        attributes: { goalId: goal.id },
      })
      expect(JSON.stringify(event)).not.toContain('Private goal title')
      expect(JSON.stringify(event)).not.toContain('Private current level')
    } finally {
      await database.client.user.delete({ where: { id: userId } })
    }
  })

  it('rolls back the business goal when its milestone event cannot be written', async () => {
    const userId = randomUUID()
    const failingDatabase = {
      $transaction: (work: (tx: unknown) => Promise<unknown>) =>
        database.client.$transaction(async (tx) =>
          work({
            user: tx.user,
            learningGoal: tx.learningGoal,
            productEvent: {
              createMany: async () => {
                throw new Error('synthetic event write failure')
              },
            },
          }),
        ),
    }

    await expect(
      new LearningGoalRepository(failingDatabase as never, 'v02-integration').create({
        actorUserId: userId,
        actorTimezone: 'Asia/Shanghai',
        input: {
          title: 'Rollback synthetic goal',
          currentLevel: 'Rollback synthetic level',
          deadline: '2027-01-30',
          weeklyMinutes: 600,
        },
        createdAt: new Date(),
      }),
    ).rejects.toThrow('synthetic event write failure')
    expect(await database.client.learningGoal.count({ where: { userId } })).toBe(0)
    expect(await database.client.user.count({ where: { id: userId } })).toBe(0)
  })
})
