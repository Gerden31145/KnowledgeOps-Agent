import { randomUUID } from 'node:crypto'

import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createDatabaseClient } from '../../packages/database/src/index.js'
import {
  cleanupFirstCohortEvents,
  queryFirstCohortReport,
} from '../../scripts/first-cohort/report.js'
import { databaseUrl } from '../e2e/environment.js'
import prepareDatabase from '../e2e/prepare-database.js'

const database = createDatabaseClient(databaseUrl)
const postgres = new Client({ connectionString: databaseUrl })
const userA = randomUUID()
const userB = randomUUID()
const anonymousA = `v04${'a'.repeat(40)}`
const goalA = randomUUID()
const planA = randomUUID()
const taskA = randomUUID()
const courseA = randomUUID()
const secondGoalA = randomUUID()
const secondPlanA = randomUUID()
const secondTaskA = randomUUID()
const goalB = randomUUID()
const planB = randomUUID()
const taskB = randomUUID()
const courseB = randomUUID()
const eventPrefix = randomUUID()
const at = (value: string) => new Date(value)
const usage = (inputTokens: number, outputTokens: number, costMicrounits: number) => ({
  usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
  pricing: {
    currency: 'CNY',
    inputMicrounitsPerMillionTokens: 1_000_000,
    outputMicrounitsPerMillionTokens: 1_000_000,
  },
  costMicrounits,
  usageComplete: true,
  warnings: [],
})

async function createPlanFixture(input: {
  userId: string
  goalId: string
  planId: string
  taskId: string
  courseId: string
  createdAt: Date
}) {
  await database.learningGoal.create({
    data: {
      id: input.goalId,
      userId: input.userId,
      title: 'V04 synthetic private goal',
      currentLevel: 'V04 synthetic private level',
      deadline: at('2027-01-30'),
      weeklyMinutes: 600,
    },
  })
  await postgres.query('UPDATE learning_goals SET created_at = $1 WHERE id = $2', [
    input.createdAt,
    input.goalId,
  ])
  const planRun = await database.planGenerationRun.create({
    data: {
      goalId: input.goalId,
      status: 'SUCCEEDED',
      modelCatalogId: 'v04-fixture',
      modelProvider: 'fixture',
      modelName: 'fixture-plan',
      pricingSnapshot: { currency: 'CNY' },
      modelAccounting: usage(100, 50, 200),
      appVersion: 'v04-worker',
      promptVersion: 'v04',
      outputSchemaVersion: 'v04',
      deadlineAt: new Date(Date.now() + 300_000),
    },
  })
  await postgres.query(
    'UPDATE plan_generation_runs SET queued_at = $1, started_at = $2, finished_at = $3 WHERE id = $4',
    [
      input.createdAt,
      new Date(input.createdAt.getTime() + 5_000),
      new Date(input.createdAt.getTime() + 60_000),
      planRun.id,
    ],
  )
  await database.plan.create({
    data: {
      id: input.planId,
      goalId: input.goalId,
      generationRunId: planRun.id,
      status: 'ACTIVE',
      stages: {
        create: {
          title: 'V04 synthetic stage',
          position: 0,
          tasks: {
            create: {
              id: input.taskId,
              title: 'V04 synthetic course',
              description: 'Synthetic course description',
              position: 0,
              type: 'COURSE',
              state: 'READY',
              estimatedMinutes: 30,
              course: { create: { id: input.courseId, status: 'READY' } },
            },
          },
        },
      },
    },
  })
  await postgres.query('UPDATE plans SET created_at = $1, confirmed_at = $2 WHERE id = $3', [
    input.createdAt,
    new Date(input.createdAt.getTime() + 360_000),
    input.planId,
  ])
}

async function createCourseRun(input: {
  courseId: string
  status: 'SUCCEEDED' | 'FAILED'
  queuedAt: Date
  errorCode?: string | undefined
  currency?: string | undefined
}) {
  const accounting = usage(10, 20, 40)
  const modelAccounting =
    input.currency === 'USD'
      ? { ...accounting, pricing: { ...accounting.pricing, currency: 'USD' }, costMicrounits: 7 }
      : accounting
  const run = await database.courseGenerationRun.create({
    data: {
      courseId: input.courseId,
      status: input.status,
      modelCatalogId: 'v04-fixture',
      modelProvider: 'fixture',
      modelName: 'fixture-course',
      modelAccounting,
      appVersion: 'v04-worker',
      promptVersion: 'v04',
      outputSchemaVersion: 'v04',
      errorCode: input.errorCode ?? null,
      deadlineAt: new Date(Date.now() + 300_000),
    },
  })
  await postgres.query(
    'UPDATE course_generation_runs SET queued_at = $1, started_at = $2, finished_at = $3 WHERE id = $4',
    [
      input.queuedAt,
      new Date(input.queuedAt.getTime() + 10_000),
      new Date(input.queuedAt.getTime() + 130_000),
      run.id,
    ],
  )
  return run
}

async function event(input: {
  userId?: string | undefined
  anonymousId?: string | undefined
  eventName: string
  occurredAt: Date
  planId?: string | undefined
  taskId?: string | undefined
  attributes?: Record<string, string> | undefined
}) {
  const id = randomUUID()
  await database.productEvent.create({
    data: {
      id,
      eventName: input.eventName,
      userId: input.userId ?? null,
      anonymousId: input.anonymousId ?? null,
      planId: input.planId ?? null,
      taskId: input.taskId ?? null,
      appVersion: 'v04-events',
      deduplicationKey: `${eventPrefix}:${randomUUID()}`,
      attributes: input.attributes ?? {},
    },
  })
  await postgres.query('UPDATE product_events SET occurred_at = $1 WHERE id = $2', [
    input.occurredAt,
    id,
  ])
}

beforeAll(async () => {
  await prepareDatabase()
  await postgres.connect()
  await database.user.createMany({
    data: [
      { id: userA, githubLogin: 'v04-user-a', timezone: 'Asia/Shanghai' },
      { id: userB, githubLogin: 'v04-user-b', timezone: 'UTC' },
    ],
  })
  await database.analyticsIdentityLink.create({
    data: { anonymousId: anonymousA, userId: userA, linkedAt: at('2026-11-30T16:03:00Z') },
  })
  await createPlanFixture({
    userId: userA,
    goalId: goalA,
    planId: planA,
    taskId: taskA,
    courseId: courseA,
    createdAt: at('2026-12-01T00:00:00Z'),
  })
  await createPlanFixture({
    userId: userA,
    goalId: secondGoalA,
    planId: secondPlanA,
    taskId: secondTaskA,
    courseId: randomUUID(),
    createdAt: at('2026-12-02T00:00:00Z'),
  })
  await createPlanFixture({
    userId: userB,
    goalId: goalB,
    planId: planB,
    taskId: taskB,
    courseId: courseB,
    createdAt: at('2026-12-01T00:00:00Z'),
  })
  await createCourseRun({
    courseId: courseA,
    status: 'FAILED',
    queuedAt: at('2026-12-01T00:07:00Z'),
    errorCode: 'MODEL_UPSTREAM_ERROR',
  })
  await createCourseRun({
    courseId: courseA,
    status: 'SUCCEEDED',
    queuedAt: at('2026-12-01T00:09:00Z'),
    currency: 'USD',
  })
  await createCourseRun({
    courseId: courseB,
    status: 'FAILED',
    queuedAt: at('2026-12-01T00:09:00Z'),
    errorCode: 'MODEL_OUTPUT_INVALID',
  })

  const eventNames = [
    'goal_form_viewed',
    'goal_submitted',
    'login_started',
    'login_succeeded',
    'learning_goal_created',
    'plan_ready',
    'plan_confirmed',
    'course_ready',
    'course_started',
    'course_content_viewed',
    'exercise_submitted',
    'course_passed',
  ] as const
  for (const [index, eventName] of eventNames.entries()) {
    const preLogin = index < 4
    const courseEvent = index >= 7
    await event({
      userId: preLogin && index < 3 ? undefined : userA,
      anonymousId: preLogin ? anonymousA : undefined,
      eventName,
      occurredAt: at(`2026-11-30T16:${String(index).padStart(2, '0')}:00Z`),
      planId: courseEvent || index === 5 || index === 6 ? planA : undefined,
      taskId: courseEvent ? taskA : undefined,
      attributes: eventName === 'learning_goal_created' ? { goalId: goalA } : undefined,
    })
  }
  await event({
    userId: userA,
    eventName: 'course_passed',
    occurredAt: at('2026-12-03T00:00:00Z'),
    planId: secondPlanA,
    taskId: secondTaskA,
  })
  await event({
    userId: userB,
    eventName: 'plan_ready',
    occurredAt: at('2026-12-01T00:05:00Z'),
    planId: planB,
  })
  await event({
    userId: userB,
    eventName: 'plan_confirmed',
    occurredAt: at('2026-12-01T00:06:00Z'),
    planId: planB,
  })
  await event({
    userId: userA,
    eventName: 'course_content_viewed',
    occurredAt: at('2026-12-02T16:30:00Z'),
    planId: planA,
    taskId: taskA,
  })
  await event({
    userId: userA,
    eventName: 'exercise_submitted',
    occurredAt: at('2026-12-02T16:40:00Z'),
    planId: planA,
    taskId: taskA,
  })
  await event({
    userId: userA,
    eventName: 'course_content_viewed',
    occurredAt: at('2026-12-08T01:00:00Z'),
    planId: secondPlanA,
    taskId: secondTaskA,
  })

  const version = await database.courseVersion.create({
    data: {
      courseId: courseA,
      generationRunId: (
        await database.courseGenerationRun.findFirstOrThrow({
          where: { courseId: courseA, status: 'SUCCEEDED' },
        })
      ).id,
      version: 1,
      content: { sections: [] },
      exerciseSet: { create: { body: { multipleChoice: [], followUp: {} } } },
    },
    include: { exerciseSet: true },
  })
  await database.courseQuestion.create({
    data: {
      courseVersionId: version.id,
      userId: userA,
      requestId: randomUUID(),
      fingerprint: 'a'.repeat(64),
      sectionId: 'v04',
      selectedText: 'synthetic',
      question: 'synthetic private question',
      depth: 'QUICK',
      status: 'FAILED',
      modelCatalogId: 'v04-fixture',
      modelProvider: 'fixture',
      modelName: 'fixture-question',
      modelAccounting: { usage: null, costMicrounits: null, usageComplete: false },
      appVersion: 'v04-worker',
      completedAt: at('2026-12-01T00:20:00Z'),
    },
  })
  const exercise = {
    exerciseSetId: version.exerciseSet!.id,
    userId: userA,
    fingerprint: 'b'.repeat(64),
    expectedTaskVersion: 0,
    multipleChoiceAnswers: [],
    status: 'SUCCEEDED' as const,
    modelCatalogId: 'v04-fixture',
    modelProvider: 'fixture',
    modelName: 'fixture-exercise',
    appVersion: 'v04-worker',
    completedAt: at('2026-12-01T00:21:00Z'),
  }
  await database.courseExerciseSubmission.createMany({
    data: [
      {
        ...exercise,
        requestId: randomUUID(),
        followUpAnswer: 'synthetic private answer',
        report: { passed: false },
        modelAccounting: usage(5, 6, 12),
      },
      {
        ...exercise,
        requestId: randomUUID(),
        followUpAnswer: '',
        report: { passed: true, followUp: null },
      },
    ],
  })
  for (const old of [false, true]) {
    const run = await database.agentRun.create({
      data: {
        taskId: taskA,
        kind: 'NOTE_VERIFICATION',
        status: 'SUCCEEDED',
        taskStateBeforeRun: 'READY',
        workflowVersion: 'v04',
        queuedAt: at('2026-12-01T00:22:00Z'),
        startedAt: at('2026-12-01T00:22:01Z'),
        finishedAt: at('2026-12-01T00:22:02Z'),
      },
    })
    await database.noteVerificationExecution.create({
      data: {
        runId: run.id,
        claimToken: randomUUID(),
        runVersion: 0,
        requestFingerprint: 'c'.repeat(64),
        configuration: {
          model: { modelName: 'fixture-note' },
          budget: { pricing: { currency: 'CNY' } },
        },
        deadlineAt: at('2026-12-01T00:30:00Z'),
        accounting: old
          ? {}
          : {
              attempts: [
                {
                  usage: { inputTokens: 2, outputTokens: 3, totalTokens: 5 },
                  costMicrounits: 10,
                },
              ],
              knownTotalTokens: 5,
              knownCostMicrounits: 10,
              usageComplete: true,
            },
      },
    })
  }
})

afterAll(async () => {
  try {
    await database.noteVerificationExecution.deleteMany({
      where: { run: { task: { stage: { plan: { goal: { userId: { in: [userA, userB] } } } } } } },
    })
    await database.agentRun.deleteMany({
      where: { task: { stage: { plan: { goal: { userId: { in: [userA, userB] } } } } } },
    })
    await database.productEvent.deleteMany({ where: { anonymousId: anonymousA } })
    await database.user.deleteMany({ where: { id: { in: [userA, userB] } } })
  } finally {
    await database.$disconnect()
    await postgres.end()
  }
})

describe('V04 fixed first-cohort reports', () => {
  it('keeps the first plan漏斗, ordered conversion and related technical failure', async () => {
    const rows = await queryFirstCohortReport(postgres, 'first_cohort_funnel', {
      userIds: [userA, userB],
      from: null,
      to: null,
    })
    const detail = rows.find((row) => row.recordType === 'USER' && row.userId === userA)
    expect(detail).toMatchObject({
      planId: planA,
      firstTaskId: taskA,
      farthestStep: 'course_passed',
      dropoutClass: 'COMPLETED',
      release: 'v04-events',
      coursePassedAt: at('2026-11-30T16:11:00Z'),
    })
    expect(rows.find((row) => row.recordType === 'USER' && row.userId === userB)).toMatchObject({
      planId: planB,
      dropoutClass: 'TECHNICAL_FAILURE',
    })
    expect(
      rows.find((row) => row.recordType === 'STEP_SUMMARY' && row.stepName === 'goal_submitted'),
    ).toMatchObject({
      cohortSize: '2',
      previousStepCount: '1',
      stepCount: '1',
      conversionRate: '1.0000',
    })
    expect(
      rows.find((row) => row.recordType === 'STEP_SUMMARY' && row.stepName === 'goal_form_viewed'),
    ).toMatchObject({
      cohortSize: '2',
      previousStepCount: '2',
      stepCount: '1',
      conversionRate: '0.5000',
    })
  })

  it('keeps every generation Run, raw errors, durations and percentile summaries', async () => {
    const rows = await queryFirstCohortReport(postgres, 'generation_failures', {
      userIds: [userA, userB],
      from: at('2026-12-01T00:00:00Z'),
      to: at('2026-12-01T01:00:00Z'),
    })
    expect(rows.filter((row) => row.recordType === 'RUN')).toHaveLength(5)
    expect(rows.find((row) => row.errorCode === 'MODEL_UPSTREAM_ERROR')).toMatchObject({
      errorClass: 'UPSTREAM',
      queueMs: '10000',
      executionMs: '120000',
      totalMs: '130000',
    })
    expect(rows.find((row) => row.recordType === 'SUMMARY' && row.runType === 'ALL')).toMatchObject(
      {
        sampleCount: '5',
        completedSampleCount: '5',
        failedRunCount: '2',
        p50TotalMs: 130_000,
        p95TotalMs: 130_000,
        maxTotalMs: '130000',
      },
    )
  })

  it('uses learner timezones and marks Day 2—6 for external recall review only', async () => {
    const rows = await queryFirstCohortReport(postgres, 'learning_activity_days', {
      userIds: [userA],
      from: null,
      to: null,
    })
    const dayTwo = rows.find(
      (row) =>
        row.recordType === 'ACTIVITY' && row.localDate === '2026-12-03' && row.taskId === taskA,
    )
    expect(dayTwo).toMatchObject({
      localDate: '2026-12-03',
      dayZero: '2026-12-01',
      dayIndex: 2,
      eventCount: '2',
      returnReviewClass: 'DAY_2_6_CANDIDATE',
    })
    expect(rows.find((row) => row.recordType === 'USER_SUMMARY')).toMatchObject({
      day2To6ActiveDays: '1',
      returnReviewClass: 'REVIEW_WITH_EXTERNAL_RECALL_SCHEDULE',
    })
    expect(
      rows.some((row) => row.dayIndex === 7 && row.returnReviewClass === 'OUTSIDE_DAY_2_6_WINDOW'),
    ).toBe(true)
  })

  it('separates currencies and retains known and unknown usage without zero filling', async () => {
    const rows = await queryFirstCohortReport(postgres, 'model_usage_daily', {
      userIds: [userA],
      from: null,
      to: null,
    })
    expect(rows.find((row) => row.operation === 'PLAN_GENERATION')).toMatchObject({
      currency: 'CNY',
      runCount: '1',
      totalTokens: '150',
      knownCostMicrounits: '200',
      unknownUsageCount: '0',
    })
    expect(rows.filter((row) => row.operation === 'PLAN_GENERATION')).toHaveLength(2)
    expect(rows.find((row) => row.operation === 'COURSE_QUESTION')).toMatchObject({
      totalTokens: null,
      knownCostMicrounits: null,
      incompleteUsageCount: '1',
      unknownUsageCount: '1',
    })
    expect(rows.filter((row) => row.operation === 'COURSE_EXERCISE')).toHaveLength(1)
    expect(rows.find((row) => row.operation === 'COURSE_EXERCISE')).toMatchObject({
      runCount: '1',
      successCount: '1',
      failureCount: '0',
      totalTokens: '11',
    })
    expect(rows.find((row) => row.operation === 'NOTE_VERIFICATION')).toMatchObject({
      release: 'UNKNOWN',
      runCount: '2',
      totalTokens: '5',
      knownCostMicrounits: '10',
      incompleteUsageCount: '1',
      unknownUsageCount: '1',
    })
    const courseCurrencies = rows
      .filter((row) => row.operation === 'COURSE_GENERATION')
      .map((row) => row.currency)
    expect(courseCurrencies.sort()).toEqual(['CNY', 'USD'])
  })

  it('defaults cleanup to rollback and only removes identity links after explicit analysis completion', async () => {
    const retentionUser = randomUUID()
    const anonymousId = `v04${'z'.repeat(40)}`
    const cutoff = at('2026-12-01T00:00:00Z')
    const baseline = await cleanupFirstCohortEvents(postgres, {
      cutoff,
      analysisEnded: null,
      execute: false,
    })
    await database.user.create({ data: { id: retentionUser } })
    await database.analyticsIdentityLink.create({
      data: { userId: retentionUser, anonymousId, linkedAt: at('2026-09-01T00:00:00Z') },
    })
    for (const occurredAt of [at('2026-09-01T00:00:00Z'), at('2026-12-15T00:00:00Z')]) {
      await event({ anonymousId, eventName: 'goal_submitted', occurredAt })
    }
    try {
      const dryRun = await cleanupFirstCohortEvents(postgres, {
        cutoff,
        analysisEnded: null,
        execute: false,
      })
      expect(dryRun).toEqual({
        deletedEventCount: baseline.deletedEventCount + 1,
        deletedIdentityLinkCount: baseline.deletedIdentityLinkCount,
      })
      expect(await database.productEvent.count({ where: { anonymousId } })).toBe(2)

      expect(
        await cleanupFirstCohortEvents(postgres, { cutoff, analysisEnded: null, execute: true }),
      ).toEqual(dryRun)
      expect(await database.productEvent.count({ where: { anonymousId } })).toBe(1)
      expect(await database.analyticsIdentityLink.count({ where: { anonymousId } })).toBe(1)

      const finalOptions = {
        cutoff: at('2026-12-20T00:00:00Z'),
        analysisEnded: at('2026-12-16T00:00:00Z'),
      }
      const finalDryRun = await cleanupFirstCohortEvents(postgres, {
        ...finalOptions,
        execute: false,
      })
      expect(finalDryRun.deletedEventCount).toBeGreaterThanOrEqual(1)
      expect(finalDryRun.deletedIdentityLinkCount).toBeGreaterThanOrEqual(1)
      expect(await cleanupFirstCohortEvents(postgres, { ...finalOptions, execute: true })).toEqual(
        finalDryRun,
      )
      expect(await database.productEvent.count({ where: { anonymousId } })).toBe(0)
      expect(await database.analyticsIdentityLink.count({ where: { anonymousId } })).toBe(0)
    } finally {
      await database.productEvent.deleteMany({ where: { anonymousId } })
      await database.user.delete({ where: { id: retentionUser } })
    }
  })
})
