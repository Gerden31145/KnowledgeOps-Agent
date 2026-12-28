import {
  COURSE_REVIEW_POLICY,
  LangChainCourseGenerator,
  LangChainCourseReviewer,
  LangChainCourseRepairer,
  SCENARIO_PLAN_VERSIONS,
  CONTINUOUS_COURSE_VERSIONS,
  COMPACT_COURSE_VERSIONS,
  courseContextSnapshotSchema,
  type CourseGenerationRequest,
} from '@knowledgeops/agent-core'
import { createDatabaseClient } from '@knowledgeops/database'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { readFirstCohortSql } from '../../../scripts/first-cohort/report.js'
import { CourseCallLedger } from '../src/course-generation/course-call-ledger.js'
import { PlanLifecycleRepository } from '../../api/src/plans/plan-lifecycle.repository.js'
import { PlanRepository } from '../../api/src/plans/plan.repository.js'
import { CourseGenerationRepository } from '../../api/src/courses/course-generation.repository.js'
import {
  scenarioPlan,
  validPlanGenerationOutput,
} from '../../../packages/agent-core/test/fixtures/plan-generation.js'
import {
  continuousCourse,
  compactCourse,
  assembledCourse,
  validCourseLearningPackage,
} from '../../../packages/agent-core/test/fixtures/course-generation.js'
import { PlanGenerationJobProcessor } from '../src/plan-generation/plan-generation-job-processor.js'
import { PlanGenerationRunRepository } from '../src/plan-generation/plan-generation-run.repository.js'
import { FinalizePlanGenerationRun } from '../src/plan-generation/finalize-plan-generation-run.js'
import { CourseGenerationJobProcessor } from '../src/course-generation/course-generation-job-processor.js'
import { CourseGenerationRunRepository } from '../src/course-generation/course-generation-run.repository.js'
import { FinalizeCourseGenerationRun } from '../src/course-generation/finalize-course-generation-run.js'

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw new Error('DATABASE_URL is required for the M7 integration test')
const database = createDatabaseClient(databaseUrl)
const CURRENT_MODELS = [
  {
    id: 'openai-primary',
    model: 'test-model',
    pricing: {
      currency: 'CNY' as const,
      inputMicrounitsPerMillionTokens: 2_000_000,
      outputMicrounitsPerMillionTokens: 4_000_000,
    },
  },
]

async function processPlan(
  candidate: unknown,
  versions: { promptVersion: string; outputSchemaVersion: string },
) {
  const userId = randomUUID()
  const goalId = randomUUID()
  const planRunId = randomUUID()
  const now = new Date()
  await database.user.create({
    data: {
      id: userId,
      goals: {
        create: {
          id: goalId,
          title: 'Prepare for frontend internship interviews',
          currentLevel: 'Comfortable with Vue 3 and TypeScript, new to browser internals.',
          deadline: new Date(now.getTime() + 30 * 86_400_000),
          weeklyMinutes: 600,
          planGenerationRuns: {
            create: {
              id: planRunId,
              modelCatalogId: 'openai-primary',
              modelProvider: 'openai',
              modelName: 'test-model',
              pricingSnapshot: {
                currency: 'CNY',
                inputMicrounitsPerMillionTokens: 1_000_000,
                outputMicrounitsPerMillionTokens: 2_000_000,
              },
              ...versions,
              queuedAt: now,
              deadlineAt: new Date(now.getTime() + 300_000),
            },
          },
        },
      },
    },
  })
  await new PlanGenerationJobProcessor(
    new PlanGenerationRunRepository(database),
    {
      generate: async () => ({
        candidate,
        usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
      }),
    },
    new FinalizePlanGenerationRun(database),
  ).process({ generationRunId: planRunId })
  return { planRunId, userId }
}

async function createCoursePlan() {
  const { planRunId, userId } = await processPlan(validPlanGenerationOutput, {
    promptVersion: 'plan-generation-v3',
    outputSchemaVersion: 'plan-generation-output-v3',
  })
  expect(
    await database.planGenerationRun.findUniqueOrThrow({ where: { id: planRunId } }),
  ).toMatchObject({
    appVersion: 'development',
    modelAccounting: {
      usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
      costMicrounits: 200,
      usageComplete: true,
      warnings: [],
    },
  })
  const plan = await database.plan.findUniqueOrThrow({
    where: { generationRunId: planRunId },
    include: { stages: { include: { tasks: { include: { course: true } } } } },
  })
  return { plan, planRunId, userId }
}

function courseProcessor(generate: (request: CourseGenerationRequest) => Promise<unknown>) {
  return new CourseGenerationJobProcessor(
    new CourseGenerationRunRepository(database),
    { generate },
    new FinalizeCourseGenerationRun(database),
  )
}

async function readCourseUsage(userId: string) {
  const rows = await database.$queryRawUnsafe<
    {
      operation: string
      runCount: bigint
      successCount: bigint
      failureCount: bigint
      totalTokens: unknown
      knownCostMicrounits: unknown
      incompleteUsageCount: bigint
    }[]
  >(readFirstCohortSql('model_usage_daily'), [userId], null, null)
  const courseRows = rows.filter((row) => row.operation === 'COURSE_GENERATION')
  expect(courseRows).toHaveLength(1)
  return courseRows[0]!
}

describe('M7 course learning package persistence', () => {
  beforeAll(async () => database.$connect())
  afterAll(async () => database.$disconnect())

  const continuousRequests = new CourseGenerationRepository(database, 300_000, undefined, [], true)
  const continuousPlans = new PlanLifecycleRepository(
    database,
    undefined,
    300_000,
    'test',
    [],
    true,
  )

  it('M11 freezes only published ancestors, prioritizes scenario then distance and replays the same snapshot', async () => {
    const input = scenarioPlan('switch')
    const template = input.stages[0]!.tasks[0]!
    // a -> b -> c -> d, with an unrelated published root in the same scenario as d.
    const tasks = ['alpha', 'bravo', 'charlie', 'delta', 'parallel'].map((id, i, ids) => ({
      ...template,
      id,
      title: id,
      dependsOnTaskIds: i > 0 && i < 4 ? [ids[i - 1]] : [],
      teaching: { ...template.teaching, scenarioId: i === 2 ? 'vue' : 'browser' },
    }))
    const { planRunId, userId } = await processPlan(
      { ...input, stages: [{ title: 'Browser examples', tasks }] },
      SCENARIO_PLAN_VERSIONS,
    )
    try {
      const plan = await database.plan.findUniqueOrThrow({ where: { generationRunId: planRunId } })
      await continuousPlans.confirmPlan(plan.id, userId)
      const [a, b, c, d, parallel] = await database.task.findMany({
        where: { stage: { planId: plan.id } },
        orderBy: { position: 'asc' },
      })
      const versions = new Map<string, string>()
      const snippet = (id: string, length: number) => ({
        type: 'code' as const,
        language: 'javascript' as const,
        id,
        code: 'x'.repeat(length),
      })
      // Simulate exercise passes only. Enqueue, claim, validate and publish through the real repositories.
      for (const task of [parallel!, a!, b!, c!]) {
        await database.task.update({ where: { id: task.id }, data: { state: 'READY' } })
        const { generationRunId } = await continuousRequests.request(task.id, userId)
        const candidate = structuredClone(continuousCourse)
        candidate.teachingSummary.progress = task.title
        if (task.id === a!.id) {
          candidate.sections[0]!.blocks.push(
            snippet('too-big-for-remainder', 201),
            snippet('fits', 200),
          )
          candidate.teachingSummary.exampleBlockIds = ['too-big-for-remainder', 'fits']
        } else if (task.id === b!.id) {
          candidate.sections[0]!.blocks.push(
            snippet('setup', 500),
            snippet('oversized', 1201),
            snippet('extra', 300),
            snippet('fourth', 200),
            snippet('no-room', 201),
          )
          candidate.sections[2]!.blocks.push(snippet('usage', 1200))
          candidate.teachingSummary.exampleBlockIds = [
            'usage',
            'oversized',
            'setup',
            'extra',
            'fourth',
            'no-room',
          ]
        }
        const generated = await courseProcessor(async () => candidate).process({ generationRunId })
        expect(generated.status).toBe('SUCCEEDED')
        const version = await database.courseVersion.findUniqueOrThrow({
          where: { generationRunId },
          include: { exerciseSet: true, generationRun: true },
        })
        expect(version.teachingSummary).toEqual(candidate.teachingSummary)
        expect(version.exerciseSet?.body).toEqual(candidate.exercises)
        expect(version.content).toEqual({ sections: candidate.sections })
        if (task.id === c!.id)
          expect(
            courseContextSnapshotSchema.parse(version.generationRun.contextSnapshot).context,
          ).toMatchObject({
            nextTitles: ['delta'],
            previous: [
              { title: 'bravo', sameScenario: false },
              { title: 'alpha', sameScenario: false },
            ],
          })
        versions.set(task.title, version.id)
        await database.task.update({ where: { id: task.id }, data: { state: 'PASSED' } })
      }
      await database.task.update({ where: { id: d!.id }, data: { state: 'READY' } })
      const point = await database.knowledgePoint.findFirstOrThrow({ where: { planId: plan.id } })
      await database.knowledgeMastery.create({
        data: { userId, knowledgePointId: point.id, level: 'WEAK', score: 20, evidenceCount: 1 },
      })
      const { generationRunId } = await continuousRequests.request(d!.id, userId)
      const run = await database.courseGenerationRun.findUniqueOrThrow({
        where: { id: generationRunId },
      })
      expect(run).toMatchObject(COMPACT_COURSE_VERSIONS)
      const snapshot = courseContextSnapshotSchema.parse(run.contextSnapshot)
      expect(snapshot.context).toMatchObject({
        scenario: input.scenarios[0]!.description,
        teachingPlan: { problem: template.teaching.problem },
        previous: [
          {
            title: 'bravo',
            courseVersionId: versions.get('bravo'),
            sameScenario: true,
            summary: {
              exampleBlockIds: ['usage', 'oversized', 'setup', 'extra', 'fourth', 'no-room'],
            },
            examples: [
              snippet('usage', 1200),
              snippet('setup', 500),
              snippet('extra', 300),
              snippet('fourth', 200),
            ],
          },
          {
            title: 'alpha',
            courseVersionId: versions.get('alpha'),
            sameScenario: true,
            examples: [snippet('fits', 200)],
          },
        ],
      })
      expect(JSON.stringify(snapshot)).not.toMatch(
        /parallel|referenceAnswer|correctOptionId|rubric/,
      )
      await database.courseVersion.update({
        where: { id: versions.get('alpha')! },
        data: { content: {}, teachingSummary: {} },
      })
      await database.task.update({ where: { id: d!.id }, data: { title: 'changed after enqueue' } })
      await database.knowledgeMastery.updateMany({
        where: { userId },
        data: { level: 'MASTERED', score: 100 },
      })
      // Let process own the only claim. Check the exact request at the model boundary.
      const generate = vi
        .fn<(request: CourseGenerationRequest) => Promise<unknown>>()
        .mockResolvedValue(continuousCourse)
      const processor = courseProcessor(generate)
      expect((await processor.process({ generationRunId })).status).toBe('SUCCEEDED')
      expect(generate.mock.calls[0]![0]).toMatchObject(snapshot)
      expect(generate.mock.calls[0]![0].review).toMatchObject([{ key: point.key, mastery: 'WEAK' }])
      expect((await processor.process({ generationRunId })).status).toBe('SKIPPED')
      expect(generate).toHaveBeenCalledOnce()
    } finally {
      await database.user.delete({ where: { id: userId } })
    }
  })

  it('M11 keeps queued v5 after disabling new writes and discards its late result after a v4 retry', async () => {
    const { plan, userId } = await createCoursePlan()
    try {
      const { readyTaskIds } = await continuousPlans.confirmPlan(plan.id, userId)
      const taskId = readyTaskIds[0]!
      const legacy = new CourseGenerationRepository(database, 300_000)
      const queued = await legacy.request(taskId, userId)
      const repository = new CourseGenerationRunRepository(database)
      // Simulate a Run persisted before the v6 rollout.
      await database.courseGenerationRun.update({
        where: { id: queued.generationRunId },
        data: CONTINUOUS_COURSE_VERSIONS,
      })
      const claimed = await repository.claimForExecution(queued.generationRunId, new Date())
      if (claimed.status !== 'CLAIMED') throw new Error('Expected a queued course')
      expect(claimed.run.request.model).toMatchObject(CONTINUOUS_COURSE_VERSIONS)
      expect(claimed.run.request.context?.previous).toEqual([])

      // Simulate the timeout writer winning while the original model request is in flight.
      await repository.recordFailure(
        queued.generationRunId,
        claimed.run.expectedVersion,
        {
          status: 'TIMED_OUT',
          code: 'RUN_DEADLINE_EXCEEDED',
          message: 'Course generation exceeded its deadline',
        },
        claimed.run.deadlineAt,
      )
      const retry = await legacy.request(taskId, userId, queued.generationRunId)
      const reused = await continuousRequests.request(taskId, userId)
      expect(reused.generationRunId).toBe(retry.generationRunId)
      const result = await courseProcessor(async (request) => {
        expect(request.model.promptVersion).toBe('course-generation-v4')
        expect(request.context).toBeUndefined()
        return validCourseLearningPackage
      }).process({ generationRunId: retry.generationRunId })
      expect(result.status).toBe('SUCCEEDED')
      // A completion timestamp recorded just before expiry must not override the terminal state.
      await expect(
        new FinalizeCourseGenerationRun(database).execute({
          candidate: continuousCourse,
          generationRunId: queued.generationRunId,
          expectedRunVersion: claimed.run.expectedVersion,
          finishedAt: new Date(claimed.run.deadlineAt.getTime() - 1),
        }),
      ).resolves.toEqual({ status: 'SKIPPED', runStatus: 'TIMED_OUT' })
      expect(
        await database.course.findUniqueOrThrow({
          where: { taskId },
          include: { versions: { include: { exerciseSet: true } } },
        }),
      ).toMatchObject({
        status: 'READY',
        versions: [
          {
            generationRunId: retry.generationRunId,
            teachingSummary: null,
            exerciseSet: expect.anything(),
          },
        ],
      })
    } finally {
      await database.user.delete({ where: { id: userId } })
    }
  })

  it('M11 generates independently on an old plan when its published v4 prerequisite has no summary', async () => {
    const { plan, userId } = await createCoursePlan()
    try {
      const confirmed = await new PlanLifecycleRepository(database).confirmPlan(plan.id, userId)
      const root = confirmed.readyTaskIds[0]!
      const run = await database.courseGenerationRun.findFirstOrThrow({
        where: { course: { taskId: root } },
      })
      expect(run.contextSnapshot).toBeNull()
      expect(
        (
          await courseProcessor(async () => validCourseLearningPackage).process({
            generationRunId: run.id,
          })
        ).status,
      ).toBe('SUCCEEDED')
      expect(
        (await database.courseVersion.findUniqueOrThrow({ where: { generationRunId: run.id } }))
          .teachingSummary,
      ).toBeNull()
      await database.task.update({ where: { id: root }, data: { state: 'PASSED' } })
      const next = plan.stages[0]!.tasks.find(
        (task) => task.title === 'Connect scheduling to rendering',
      )!
      await database.task.update({ where: { id: next.id }, data: { state: 'READY' } })
      const { generationRunId } = await continuousRequests.request(next.id, userId)
      const generate = vi
        .fn<(request: CourseGenerationRequest) => Promise<unknown>>()
        .mockResolvedValue(continuousCourse)
      expect((await courseProcessor(generate).process({ generationRunId })).status).toBe(
        'SUCCEEDED',
      )
      expect(generate.mock.calls[0]![0].context).toMatchObject({
        teachingPlan: null,
        scenario: null,
        previous: [],
      })
    } finally {
      await database.user.delete({ where: { id: userId } })
    }
  })

  it('M11 rejects a foreign scenario and ignores a dependency edge into another user’s published course', async () => {
    const owner = await createCoursePlan()
    const other = await processPlan(scenarioPlan(), SCENARIO_PLAN_VERSIONS)
    try {
      const foreign = await database.plan.findUniqueOrThrow({
        where: { generationRunId: other.planRunId },
        include: { scenarios: true },
      })
      const { readyTaskIds } = await continuousPlans.confirmPlan(foreign.id, other.userId)
      const prerequisiteTaskId = readyTaskIds[0]!
      const { generationRunId } = await continuousRequests.request(prerequisiteTaskId, other.userId)
      expect(
        (await courseProcessor(async () => continuousCourse).process({ generationRunId })).status,
      ).toBe('SUCCEEDED')
      await database.task.update({ where: { id: prerequisiteTaskId }, data: { state: 'PASSED' } })

      const root = owner.plan.stages[0]!.tasks.find(
        (task) => task.title === 'Explain the event loop',
      )!
      await database.course.update({
        where: { taskId: root.id },
        data: { scenarioId: foreign.scenarios[0]!.id },
      })
      await expect(continuousPlans.confirmPlan(owner.plan.id, owner.userId)).rejects.toThrow(
        'current plan',
      )
      expect(
        await database.courseGenerationRun.count({ where: { courseId: root.course!.id } }),
      ).toBe(0)
      await database.course.update({ where: { taskId: root.id }, data: { scenarioId: null } })
      await continuousPlans.confirmPlan(owner.plan.id, owner.userId)
      const next = owner.plan.stages[0]!.tasks.find(
        (task) => task.title === 'Connect scheduling to rendering',
      )!
      await database.taskDependency.create({ data: { taskId: next.id, prerequisiteTaskId } })
      await database.task.update({ where: { id: next.id }, data: { state: 'READY' } })
      const accepted = await continuousRequests.request(next.id, owner.userId)
      const run = await database.courseGenerationRun.findUniqueOrThrow({
        where: { id: accepted.generationRunId },
      })
      expect(courseContextSnapshotSchema.parse(run.contextSnapshot).context.previous).toEqual([])
    } finally {
      await database.user.delete({ where: { id: owner.userId } })
      await database.user.delete({ where: { id: other.userId } })
    }
  })

  it.each([
    ['archive', 'COURSE_GENERATION_REQUEST_INVALID'],
    ['rollback', 'INTERNAL_ERROR'],
    ['invalid snapshot', 'COURSE_GENERATION_REQUEST_INVALID'],
    ['malformed exercises', 'MODEL_OUTPUT_INVALID'],
    ['copied answer', 'MODEL_OUTPUT_INVALID'],
  ] as const)('M11 prevents partial publication on %s', async (failure, errorCode) => {
    const { plan, userId } = await createCoursePlan()
    try {
      await continuousPlans.confirmPlan(plan.id, userId)
      const run = await database.courseGenerationRun.findFirstOrThrow({
        where: { course: { task: { stage: { planId: plan.id } } } },
        include: { course: true },
      })
      if (failure === 'invalid snapshot')
        await database.courseGenerationRun.update({
          where: { id: run.id },
          data: { contextSnapshot: {} },
        })
      const generate = vi.fn(async () => {
        if (failure === 'archive') await continuousPlans.archivePlan(plan.id, userId)
        if (failure === 'copied answer') {
          const candidate = structuredClone(continuousCourse)
          const { followUp, multipleChoice } = candidate.exercises
          multipleChoice[0]!.prompt += followUp.referenceAnswer
          return candidate
        }
        if (failure === 'malformed exercises') {
          // T05 observed three choices and a misplaced follow-up. Reproduce the shape only.
          const { multipleChoice, followUp } = continuousCourse.exercises
          return {
            ...continuousCourse,
            exercises: { multipleChoice: multipleChoice.slice(0, 3) },
            followUp,
          }
        }
        return continuousCourse
      })
      // Force a database varchar(64) failure on Run.update after the nested version and exercise insert.
      const processor = new CourseGenerationJobProcessor(
        new CourseGenerationRunRepository(database),
        { generate },
        new FinalizeCourseGenerationRun(database, failure === 'rollback' ? 'x'.repeat(65) : 'test'),
      )
      expect((await processor.process({ generationRunId: run.id })).status).toBe('FAILED')
      expect(generate).toHaveBeenCalledTimes(failure === 'invalid snapshot' ? 0 : 1)
      expect(
        await database.courseGenerationRun.findUniqueOrThrow({
          where: { id: run.id },
          include: { courseVersion: true, course: true },
        }),
      ).toMatchObject({
        status: 'FAILED',
        errorCode,
        courseVersion: null,
        course: { status: 'FAILED' },
      })
      expect(
        await database.productEvent.count({
          where: { taskId: run.course.taskId, eventName: 'course_ready' },
        }),
      ).toBe(0)
    } finally {
      await database.user.delete({ where: { id: userId } })
    }
  })

  it.each(['shared', 'switch', 'standalone'] as const)(
    'M11 preserves %s teaching plans and unlocks only dependency roots',
    async (mode) => {
      const candidate = scenarioPlan(mode)
      const { planRunId, userId } = await processPlan(candidate, SCENARIO_PLAN_VERSIONS)
      try {
        const plan = await database.plan.findUniqueOrThrow({
          where: { generationRunId: planRunId },
          include: { scenarios: true },
        })
        expect(plan.scenarios).toHaveLength(candidate.scenarios.length)
        for (const { id, description } of candidate.scenarios) {
          expect(plan.scenarios).toContainEqual(expect.objectContaining({ key: id, description }))
        }
        const reader = new PlanRepository(database)
        const draft = await reader.findDetailByIdForUser(plan.id, userId)
        expect(draft?.status).toBe('DRAFT')
        const roots = draft!.stages[0]!.tasks.map((task) => task.id)
        expect(roots).toHaveLength(2)
        const lifecycle = new PlanLifecycleRepository(database)
        for (let attempt = 0; attempt < 2; attempt++) {
          const result = await lifecycle.confirmPlan(plan.id, userId)
          expect(result.readyTaskIds.sort()).toEqual([...roots].sort())
        }
        const active = await reader.findDetailByIdForUser(plan.id, userId)
        expect(active?.status).toBe('ACTIVE')
        expect(active!.stages[1]!.tasks[0]!.state).toBe('BLOCKED')
        expect(active!.stages[1]!.tasks[0]!.prerequisiteTaskIds.sort()).toEqual([...roots].sort())
        const courses = await database.course.findMany({
          where: { task: { stage: { planId: plan.id } } },
          include: { task: true, generationRuns: true },
        })
        expect(courses).toHaveLength(3)
        for (const course of courses) {
          const { scenarioId, ...outline } = candidate.stages
            .flatMap((stage) => stage.tasks)
            .find((task) => task.title === course.task.title)!.teaching
          expect(course.teachingPlan).toEqual(outline)
          expect(course.scenarioId).toBe(
            scenarioId === null ? null : plan.scenarios.find((s) => s.key === scenarioId)!.id,
          )
          expect(course.generationRuns).toHaveLength(roots.includes(course.taskId) ? 1 : 0)
        }
      } finally {
        await database.user.delete({ where: { id: userId } })
      }
    },
  )

  it('M11 scopes identical scenario keys to the generated plan and cascades only its own rows', async () => {
    const first = await processPlan(scenarioPlan(), SCENARIO_PLAN_VERSIONS)
    const candidate = scenarioPlan()
    candidate.scenarios[0]!.description = 'A different browser example'
    const second = await processPlan(candidate, SCENARIO_PLAN_VERSIONS)
    try {
      const readScenario = (generationRunId: string) =>
        database.scenario.findFirstOrThrow({
          where: { plan: { generationRunId }, key: 'browser' },
          include: {
            courses: { select: { task: { select: { stage: { select: { planId: true } } } } } },
          },
        })
      const a = await readScenario(first.planRunId)
      const b = await readScenario(second.planRunId)
      expect(a.id).not.toBe(b.id)
      expect(a.description).not.toBe(b.description)
      for (const scenario of [a, b]) {
        expect(scenario.courses).toHaveLength(3)
        expect(scenario.courses.every((c) => c.task.stage.planId === scenario.planId)).toBe(true)
      }
      await database.plan.delete({ where: { id: a.planId } })
      expect(await database.scenario.findUnique({ where: { id: a.id } })).toBeNull()
      expect(await readScenario(second.planRunId)).toEqual(b)
    } finally {
      await database.user.deleteMany({ where: { id: { in: [first.userId, second.userId] } } })
    }
  })

  it.each(['unknown scenario', 'cycle'])(
    'M11 rejects %s without publishing a draft',
    async (failure) => {
      const candidate = scenarioPlan()
      const first = candidate.stages[0]!.tasks[0]!
      if (failure === 'cycle') first.dependsOnTaskIds.push('vue-scheduling')
      else first.teaching.scenarioId = 'missing'
      const { planRunId, userId } = await processPlan(candidate, SCENARIO_PLAN_VERSIONS)
      try {
        expect(
          await database.planGenerationRun.findUniqueOrThrow({
            where: { id: planRunId },
            include: { plan: true },
          }),
        ).toMatchObject({ status: 'FAILED', errorCode: 'MODEL_OUTPUT_INVALID', plan: null })
      } finally {
        await database.user.delete({ where: { id: userId } })
      }
    },
  )

  const reviewedPlans = new PlanLifecycleRepository(
    database,
    undefined,
    300_000,
    'test',
    CURRENT_MODELS,
    true,
    true,
  )
  const reviewedRequests = new CourseGenerationRepository(
    database,
    300_000,
    undefined,
    CURRENT_MODELS,
    true,
    true,
  )
  const question = assembledCourse.exercises.multipleChoice[0]!
  const draft = structuredClone(assembledCourse)
  draft.exercises.multipleChoice[0] = { ...question, prompt: 'AbortController 如何取消请求？' }
  const compactDraft = structuredClone(compactCourse)
  compactDraft.multipleChoice[0]!.prompt = draft.exercises.multipleChoice[0]!.prompt
  const issue = {
    category: 'EXERCISE',
    evidence: { ref: 'Q01', quote: 'AbortController' },
    basis: null,
    impact: '取消 API 超出本课范围',
    repairGoal: '改考事件循环',
  }
  const legacyPatch = {
    sections: [],
    teachingSummary: null,
    multipleChoice: [question],
    followUp: null,
  }
  const { prompt, options, correctAnswer, explanation } = compactCourse.multipleChoice[0]!
  const patch = {
    teachingSummary: null,
    replacements: [{ target: 'R1', content: { prompt, options, correctAnswer, explanation } }],
  }
  const raw = {
    response_metadata: { finish_reason: 'stop' },
    usage_metadata: { input_tokens: 100, output_tokens: 50, total_tokens: 150 },
  }
  function reviewedWorker(invoke: () => Promise<unknown>) {
    const factory = () => ({ withStructuredOutput: () => ({ invoke }) }) as never
    const config = { apiKey: 'offline' }
    return new CourseGenerationJobProcessor(
      new CourseGenerationRunRepository(database),
      new LangChainCourseGenerator(config, factory),
      new FinalizeCourseGenerationRun(database),
      {
        reviewer: new LangChainCourseReviewer(config, factory),
        repairer: new LangChainCourseRepairer(config, factory),
      },
    )
  }

  function readReviewInput(content: string) {
    return JSON.parse(content, (_, value) => (value?.ref ? value.text : value))
  }

  it.each([
    ['course-review-v1', 'course-repair-v1'],
    ['course-review-v2', 'course-repair-v1'],
    ['course-review-v2', 'course-repair-v2'],
    ['course-review-v3', 'course-repair-v2'],
  ] as const)('Q10 preserves frozen %s with %s', async (review, repair) => {
    const { plan, userId } = await createCoursePlan()
    try {
      const { readyTaskIds } = await reviewedPlans.confirmPlan(plan.id, userId)
      const job = await reviewedRequests.request(readyTaskIds[0]!, userId)
      const where = { id: job.generationRunId }
      const run = await database.courseGenerationRun.findUniqueOrThrow({ where })
      const snapshot = courseContextSnapshotSchema.parse(run.contextSnapshot)
      expect(snapshot.reviewPolicy).toEqual({
        review: 'course-review-v3',
        repair: 'course-repair-v3',
      })
      expect(
        courseContextSnapshotSchema.safeParse({
          ...snapshot,
          reviewPolicy: { review: 'course-review-v1', repair: 'course-repair-v2' },
        }).success,
      ).toBe(false)
      expect(
        courseContextSnapshotSchema.safeParse({
          ...snapshot,
          reviewPolicy: { review: 'course-review-v2', repair: 'course-repair-v3' },
        }).success,
      ).toBe(false)
      await database.courseGenerationRun.update({
        where,
        data: {
          contextSnapshot: {
            ...snapshot,
            reviewPolicy: { review, repair },
          },
        },
      })
      const numbered = { ...issue, severity: 'BLOCKING' }
      const legacy = {
        ...numbered,
        evidence: { path: 'draft.exercises.multipleChoice.0.prompt', quote: 'AbortController' },
      }
      const invoke = vi
        .fn()
        .mockResolvedValueOnce({ parsed: compactDraft, raw })
        .mockResolvedValueOnce({
          parsed: {
            issues: [
              review === 'course-review-v1'
                ? legacy
                : review === 'course-review-v2'
                  ? numbered
                  : issue,
            ],
          },
          raw,
        })
        .mockResolvedValueOnce({
          parsed:
            repair === 'course-repair-v1' ? legacyPatch : { replacements: patch.replacements },
          raw,
        })
        .mockResolvedValueOnce({ parsed: { issues: [] }, raw })
      expect(await reviewedWorker(invoke).process(job)).toMatchObject({ status: 'SUCCEEDED' })
      expect(invoke).toHaveBeenCalledTimes(4)
      expect(readReviewInput(invoke.mock.calls[1]![0][1].content).draft).toEqual(draft)
      expect('targets' in JSON.parse(invoke.mock.calls[2]![0][1].content)).toBe(
        repair === 'course-repair-v2',
      )
      expect(readReviewInput(invoke.mock.calls[3]![0][1].content).draft).toEqual(assembledCourse)
      for (const call of [1, 3]) {
        const first = JSON.parse(invoke.mock.calls[call]![0][1].content).draft.exercises
          .multipleChoice[0]
        expect(first.prompt.ref).toBe(review === 'course-review-v1' ? undefined : 'Q01')
      }
    } finally {
      await database.user.delete({ where: { id: userId } })
    }
  })

  it.each(['pass', 'repair', 'over budget after approval'])(
    'Q03 publishes only the reviewed package once on %s',
    async (mode) => {
      const { plan, userId } = await createCoursePlan()
      try {
        const { readyTaskIds } = await reviewedPlans.confirmPlan(plan.id, userId)
        // Disabling the flag after confirmation must not downgrade a queued Run.
        const { generationRunId } = await continuousRequests.request(readyTaskIds[0]!, userId)
        const read = () =>
          database.courseGenerationRun.findUniqueOrThrow({
            where: { id: generationRunId },
            include: {
              courseVersion: { include: { exerciseSet: true } },
              course: { include: { versions: true } },
            },
          })
        expect(await read()).toMatchObject({
          contextSnapshot: { reviewPolicy: COURSE_REVIEW_POLICY },
          modelAccounting: {
            budget: {
              maxCalls: 4,
              maxTotalTokens: 65536,
              maxCostMicrounits: 196608,
              reviewReserve: { tokens: 16384, costMicrounits: 49152, timeMs: 75000 },
            },
          },
        })
        const repair = mode === 'repair'
        const overBudget = mode === 'over budget after approval'
        const issues = repair ? [issue] : []
        const duplicate = vi.fn()
        const invoke = vi
          .fn()
          .mockResolvedValueOnce({ parsed: repair ? compactDraft : compactCourse, raw })
          .mockImplementationOnce(async () => {
            const current = await read()
            expect(current.courseVersion).toBeNull()
            expect(await reviewedWorker(duplicate).process({ generationRunId })).toMatchObject({
              status: 'SKIPPED',
              reason: 'CONCURRENT_EXECUTION',
            })
            await expect(
              new FinalizeCourseGenerationRun(database).execute({
                generationRunId,
                expectedRunVersion: current.version,
                candidate: assembledCourse,
                finishedAt: new Date(),
              }),
            ).rejects.toMatchObject({ code: 'COURSE_REVIEW_REQUIRED' })
            return {
              parsed: { issues },
              raw: overBudget
                ? {
                    usage_metadata: { input_tokens: 65536, output_tokens: 50, total_tokens: 65586 },
                  }
                : raw,
            }
          })
          .mockResolvedValueOnce({ parsed: patch, raw })
          .mockResolvedValueOnce({ parsed: { issues: [] }, raw })
        const worker = reviewedWorker(invoke)
        expect(await worker.process({ generationRunId })).toMatchObject({ status: 'SUCCEEDED' })
        expect(await worker.process({ generationRunId })).toMatchObject({
          status: 'SKIPPED',
          reason: 'TERMINAL',
        })
        expect(duplicate).not.toHaveBeenCalled()
        const count = repair ? 4 : 2
        expect(invoke).toHaveBeenCalledTimes(count)
        const lastInput = JSON.parse(invoke.mock.calls[count - 1]![0][1].content)
        expect(lastInput.draft.exercises.multipleChoice[0].prompt).toEqual({
          ref: 'Q01',
          text: question.prompt,
        })
        expect(readReviewInput(invoke.mock.calls[count - 1]![0][1].content).draft).toEqual(
          assembledCourse,
        )
        if (repair) {
          const repairInput = JSON.parse(invoke.mock.calls[2]![0][1].content)
          expect(repairInput.summaryIssues).toEqual([])
          expect(repairInput.targets).toHaveLength(1)
          expect(repairInput.targets[0]).toMatchObject({
            target: 'R1',
            required: true,
            path: 'draft.exercises.multipleChoice.0',
          })
          expect(repairInput.targets[0].issues[0].evidence).toEqual({
            path: 'draft.exercises.multipleChoice.0.prompt',
            quote: 'AbortController',
          })
          expect(repairInput.draft).toEqual(draft)
        }
        expect(lastInput).not.toHaveProperty('issues')
        expect(lastInput).not.toHaveProperty('targets')
        const run = await read()
        expect(run.course.versions).toHaveLength(1)
        expect(run.courseVersion).toMatchObject({
          content: { sections: assembledCourse.sections },
          teachingSummary: assembledCourse.teachingSummary,
          exerciseSet: { body: assembledCourse.exercises },
        })
        const totalTokens = overBudget ? 65_736 : count * 150
        expect(run.modelAccounting).toMatchObject({
          usageComplete: true,
          usage: { totalTokens },
          warnings: overBudget ? ['MODEL_BUDGET_EXCEEDED'] : [],
          costMicrounits: overBudget ? 131_672 : count * 400,
          attempts: [
            { node: 'DRAFT' },
            { node: 'REVIEW', needsRepair: repair },
            ...(repair ? [{ node: 'REPAIR' }, { node: 'RECHECK', needsRepair: false }] : []),
          ],
        })
        expect(JSON.stringify(run.modelAccounting)).not.toContain('AbortController')
        const report = await readCourseUsage(userId)
        expect(report.runCount).toBe(1n)
        expect(Number(report.totalTokens)).toBe(totalTokens)
      } finally {
        await database.user.delete({ where: { id: userId } })
      }
    },
  )

  it('Q10 rechecks and publishes a summary-only fix with the original example references', async () => {
    const { plan, userId } = await createCoursePlan()
    try {
      const { readyTaskIds } = await reviewedPlans.confirmPlan(plan.id, userId)
      const job = await reviewedRequests.request(readyTaskIds[0]!, userId)
      const incorrect = structuredClone(compactCourse)
      incorrect.teachingSummary.progress = 'Promise.then 同步执行回调。'
      const problem = {
        category: 'FACT_OR_CODE',
        evidence: { ref: 'T02', quote: incorrect.teachingSummary.progress },
        basis: null,
        impact: '读者会误判日志顺序。',
        repairGoal: '说明微任务的执行时机。',
      }
      const invoke = vi
        .fn()
        .mockResolvedValueOnce({ parsed: incorrect, raw })
        .mockResolvedValueOnce({ parsed: { issues: [problem] }, raw })
        .mockResolvedValueOnce({
          parsed: { replacements: [], teachingSummary: compactCourse.teachingSummary },
          raw,
        })
        .mockResolvedValueOnce({ parsed: { issues: [] }, raw })
      expect(await reviewedWorker(invoke).process(job)).toMatchObject({ status: 'SUCCEEDED' })
      expect(invoke).toHaveBeenCalledTimes(4)
      expect(JSON.parse(invoke.mock.calls[2]![0][1].content)).toMatchObject({
        targets: [],
        summaryIssues: [{ evidence: { path: 'draft.teachingSummary.progress' } }],
      })
      expect(readReviewInput(invoke.mock.calls[3]![0][1].content).draft).toEqual(assembledCourse)
      const run = await database.courseGenerationRun.findUniqueOrThrow({
        where: { id: job.generationRunId },
        include: { courseVersion: { include: { exerciseSet: true } } },
      })
      expect(run.courseVersion).toMatchObject({
        content: { sections: assembledCourse.sections },
        teachingSummary: assembledCourse.teachingSummary,
        exerciseSet: { body: assembledCourse.exercises },
      })
    } finally {
      await database.user.delete({ where: { id: userId } })
    }
  })

  it('Q04 compares the same out-of-scope question with and without review', async () => {
    const baseline = new PlanLifecycleRepository(
      database,
      undefined,
      300_000,
      'test',
      CURRENT_MODELS,
      true,
    )
    for (const plans of [baseline, reviewedPlans]) {
      const { plan, userId } = await createCoursePlan()
      try {
        const { readyTaskIds } = await plans.confirmPlan(plan.id, userId)
        const job = await continuousRequests.request(readyTaskIds[0]!, userId)
        const invoke = vi
          .fn()
          .mockResolvedValueOnce({ parsed: structuredClone(compactDraft), raw })
          .mockResolvedValueOnce({ parsed: { issues: [issue] }, raw })
          .mockResolvedValueOnce({ parsed: patch, raw })
          .mockResolvedValueOnce({ parsed: { issues: [] }, raw })
        expect(await reviewedWorker(invoke).process(job)).toMatchObject({ status: 'SUCCEEDED' })
        const reviewed = plans === reviewedPlans
        const calls = reviewed ? 4 : 1
        expect(invoke).toHaveBeenCalledTimes(calls)
        if (reviewed)
          expect(readReviewInput(invoke.mock.calls[1]![0][1].content).draft).toEqual(draft)
        const run = await database.courseGenerationRun.findUniqueOrThrow({
          where: { id: job.generationRunId },
          include: { courseVersion: { include: { exerciseSet: true } } },
        })
        expect(run.courseVersion?.exerciseSet?.body).toEqual(
          reviewed ? assembledCourse.exercises : draft.exercises,
        )
        expect(run.modelAccounting).toMatchObject({
          usage: { totalTokens: 150 * calls },
          costMicrounits: 400 * calls,
          usageComplete: true,
        })
      } finally {
        await database.user.delete({ where: { id: userId } })
      }
    }
  })

  it('Q04 keeps queued review mandatory and uses the disabled flag only on a new retry', async () => {
    const { plan, userId } = await createCoursePlan()
    try {
      const { readyTaskIds } = await reviewedPlans.confirmPlan(plan.id, userId)
      const taskId = readyTaskIds[0]!
      const queued = await reviewedRequests.request(taskId, userId)
      const disabled = new CourseGenerationRepository(
        database,
        300_000,
        undefined,
        CURRENT_MODELS,
        true,
        false,
      )
      expect(await disabled.request(taskId, userId)).toEqual(queued)
      const invoke = vi
        .fn()
        .mockResolvedValueOnce({ parsed: compactDraft, raw })
        .mockRejectedValueOnce(new Error('review unavailable'))
        .mockResolvedValueOnce({ parsed: compactCourse, raw })
      const worker = reviewedWorker(invoke)
      const read = (id: string) =>
        database.courseGenerationRun.findUniqueOrThrow({
          where: { id },
          include: { courseVersion: true },
        })
      expect(await worker.process(queued)).toMatchObject({ status: 'FAILED' })
      const failed = await read(queued.generationRunId)
      expect(failed).toMatchObject({
        status: 'FAILED',
        errorCode: 'MODEL_UPSTREAM_ERROR',
        courseVersion: null,
        contextSnapshot: { reviewPolicy: COURSE_REVIEW_POLICY },
        modelAccounting: {
          budget: { maxCalls: 4 },
          attempts: [{ node: 'DRAFT' }, { node: 'REVIEW' }],
        },
      })
      const retry = await disabled.request(taskId, userId, queued.generationRunId)
      expect(retry.generationRunId).not.toBe(queued.generationRunId)
      expect(await worker.process(queued)).toMatchObject({ status: 'SKIPPED', reason: 'TERMINAL' })
      expect(await worker.process(retry)).toMatchObject({ status: 'SUCCEEDED' })
      const published = await read(retry.generationRunId)
      expect(published).toMatchObject({
        retryOfRunId: queued.generationRunId,
        ...COMPACT_COURSE_VERSIONS,
        modelAccounting: { budget: { maxCalls: 1 }, attempts: [{ node: 'DRAFT' }] },
        courseVersion: { content: { sections: assembledCourse.sections } },
      })
      expect(published.contextSnapshot).not.toHaveProperty('reviewPolicy')
      expect(await read(queued.generationRunId)).toEqual(failed)
      expect(invoke).toHaveBeenCalledTimes(3)
    } finally {
      await database.user.delete({ where: { id: userId } })
    }
  })

  it.each([
    ['damaged budget', 0, 'COURSE_GENERATION_REQUEST_INVALID'],
    ['unknown usage', 1, 'MODEL_USAGE_UNKNOWN'],
    ['truncated draft', 1, 'MODEL_OUTPUT_INVALID'],
    ['missing explanatory text', 1, 'MODEL_OUTPUT_INVALID'],
    ['no review budget', 1, 'MODEL_BUDGET_EXCEEDED'],
    ['legacy suggestion', 2, 'MODEL_OUTPUT_INVALID'],
    ['bad evidence', 2, 'MODEL_OUTPUT_INVALID'],
    ['review unavailable', 2, 'MODEL_UPSTREAM_ERROR'],
    ['bad repair', 3, 'MODEL_OUTPUT_INVALID'],
    ['unauthorized summary', 3, 'MODEL_OUTPUT_INVALID'],
    ['incomplete repair', 3, 'MODEL_OUTPUT_INVALID'],
    ['no recheck budget', 3, 'MODEL_BUDGET_EXCEEDED'],
    ['stale recheck quote', 4, 'MODEL_OUTPUT_INVALID'],
    ['still blocking', 4, 'COURSE_REVIEW_REJECTED'],
    ['archive during recheck', 4, 'COURSE_GENERATION_REQUEST_INVALID'],
    ['late recheck', 4, 'RUN_DEADLINE_EXCEEDED'],
  ] as const)('Q03 stops without publishing on %s', async (mode, count, errorCode) => {
    const { plan, userId } = await createCoursePlan()
    try {
      const { readyTaskIds } = await reviewedPlans.confirmPlan(plan.id, userId)
      const taskId = readyTaskIds[0]!
      const { generationRunId } = await reviewedRequests.request(taskId, userId)
      const where = { id: generationRunId }
      if (mode === 'damaged budget')
        await database.courseGenerationRun.update({
          where,
          data: {
            modelAccounting: {
              budget: {
                maxCalls: 1,
                maxTotalTokens: 32768,
                maxOutputTokens: 16384,
                maxCostMicrounits: null,
                reviewReserve: null,
              },
              attempts: [],
            },
          },
        })
      const exhausted = {
        usage_metadata: { input_tokens: 65536, output_tokens: 50, total_tokens: 65586 },
      }
      const invoke = vi
        .fn()
        .mockResolvedValueOnce({
          parsed:
            mode === 'missing explanatory text'
              ? {
                  ...compactDraft,
                  sections: Array(3).fill({
                    title: 'Only hints',
                    blocks: [{ type: 'hint', text: 'hint' }],
                  }),
                }
              : compactDraft,
          raw:
            mode === 'unknown usage'
              ? {}
              : mode === 'no review budget'
                ? exhausted
                : mode === 'truncated draft'
                  ? { ...raw, response_metadata: { finish_reason: 'length' } }
                  : raw,
        })
        .mockImplementationOnce(async () => {
          if (mode === 'review unavailable') throw new Error('private upstream details')
          return {
            parsed: {
              issues: [
                mode === 'bad evidence'
                  ? { ...issue, evidence: { ...issue.evidence, quote: 'absent' } }
                  : issue,
                ...(mode === 'legacy suggestion'
                  ? [{ ...issue, category: 'STYLE', severity: 'SUGGESTION' }]
                  : []),
                ...(mode === 'incomplete repair'
                  ? [
                      {
                        ...issue,
                        evidence: {
                          ref: 'Q08',
                          quote: assembledCourse.exercises.multipleChoice[1]!.prompt,
                        },
                      },
                    ]
                  : []),
              ],
            },
            raw,
          }
        })
        .mockResolvedValueOnce({
          parsed:
            mode === 'bad repair'
              ? {
                  ...patch,
                  replacements: [{ target: 'R2', content: patch.replacements[0]!.content }],
                }
              : mode === 'unauthorized summary'
                ? {
                    ...patch,
                    teachingSummary: {
                      ...compactCourse.teachingSummary,
                      progress: '未经授权修改摘要',
                    },
                  }
                : patch,
          raw: mode === 'no recheck budget' ? exhausted : raw,
        })
        .mockImplementationOnce(async () => {
          if (mode === 'archive during recheck') await reviewedPlans.archivePlan(plan.id, userId)
          if (mode === 'late recheck') {
            await database.courseGenerationRun.update({
              where,
              data: { deadlineAt: new Date(Date.now() - 1) },
            })
            await new CourseGenerationRunRepository(database).timeoutExpired(10, new Date())
          }
          return {
            parsed: {
              issues:
                mode === 'still blocking'
                  ? [{ ...issue, evidence: { ...issue.evidence, quote: '事件循环' } }]
                  : mode === 'stale recheck quote'
                    ? [issue]
                    : [],
            },
            raw,
          }
        })
      const late = mode === 'late recheck'
      expect(await reviewedWorker(invoke).process({ generationRunId })).toMatchObject({
        status: late ? 'SKIPPED' : 'FAILED',
      })
      expect(invoke).toHaveBeenCalledTimes(count)
      const run = await database.courseGenerationRun.findUniqueOrThrow({
        where,
        include: { courseVersion: true, course: true },
      })
      expect(run).toMatchObject({
        status: late ? 'TIMED_OUT' : 'FAILED',
        errorCode,
        courseVersion: null,
        course: { status: 'FAILED' },
      })
      if (
        mode === 'missing explanatory text' ||
        mode === 'legacy suggestion' ||
        mode === 'bad evidence' ||
        mode === 'stale recheck quote' ||
        mode === 'bad repair' ||
        mode === 'unauthorized summary' ||
        mode === 'incomplete repair' ||
        mode === 'still blocking' ||
        mode === 'archive during recheck'
      )
        expect(run.modelAccounting).toMatchObject({
          usageComplete: true,
          usage: { totalTokens: count * 150 },
        })
      if (late)
        expect(run.modelAccounting).toMatchObject({
          usageComplete: false,
          usage: { totalTokens: 450 },
        })
      if (mode === 'still blocking') {
        const retry = await reviewedRequests.request(taskId, userId, generationRunId)
        expect(
          await database.courseGenerationRun.findUniqueOrThrow({
            where: { id: retry.generationRunId },
          }),
        ).toMatchObject({
          retryOfRunId: generationRunId,
          contextSnapshot: { reviewPolicy: COURSE_REVIEW_POLICY },
          modelAccounting: { attempts: [] },
        })
        const retryModel = vi
          .fn()
          .mockResolvedValueOnce({ parsed: compactCourse, raw })
          .mockResolvedValueOnce({ parsed: { issues: [] }, raw })
        expect(await reviewedWorker(retryModel).process(retry)).toMatchObject({
          status: 'SUCCEEDED',
        })
        expect(retryModel).toHaveBeenCalledTimes(2)
      }
    } finally {
      await database.user.delete({ where: { id: userId } })
    }
  })

  it('Q01 prevents another model call while the first worker owns the Run', async () => {
    const { plan, userId } = await createCoursePlan()
    try {
      const lifecycle = new PlanLifecycleRepository(
        database,
        undefined,
        180_000,
        'test',
        CURRENT_MODELS,
      )
      const { readyTaskIds } = await lifecycle.confirmPlan(plan.id, userId)
      const { generationRunId } = await continuousRequests.request(readyTaskIds[0]!, userId)
      const read = () =>
        database.courseGenerationRun.findUniqueOrThrow({ where: { id: generationRunId } })
      expect((await read()).modelAccounting).toMatchObject({
        budget: { maxCalls: 1 },
        attempts: [],
      })
      const duplicate = vi.fn(async () => validCourseLearningPackage)
      const first = courseProcessor(async () => {
        expect((await read()).modelAccounting).toMatchObject({
          attempts: [{ node: 'DRAFT', sequence: 1, finishedAt: null, usage: null }],
        })
        expect(await courseProcessor(duplicate).process({ generationRunId })).toMatchObject({
          status: 'SKIPPED',
          reason: 'CONCURRENT_EXECUTION',
        })
        return {
          candidate: validCourseLearningPackage,
          usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
        }
      })
      expect((await first.process({ generationRunId })).status).toBe('SUCCEEDED')
      expect(duplicate).not.toHaveBeenCalled()
      expect((await read()).modelAccounting).toMatchObject({
        usageComplete: true,
        costMicrounits: 22,
        pricing: CURRENT_MODELS[0]!.pricing,
        attempts: [
          { node: 'DRAFT', errorCode: null, costMicrounits: 22, durationMs: expect.any(Number) },
        ],
      })
    } finally {
      await database.user.delete({ where: { id: userId } })
    }
  })

  it('Q01 publishes a valid over-budget course once and reports its full usage in M10', async () => {
    const { plan, userId } = await createCoursePlan()
    try {
      const lifecycle = new PlanLifecycleRepository(
        database,
        undefined,
        180_000,
        'test',
        CURRENT_MODELS,
      )
      const { readyTaskIds } = await lifecycle.confirmPlan(plan.id, userId)
      const { generationRunId } = await continuousRequests.request(readyTaskIds[0]!, userId)
      const usage = { inputTokens: 16_616, outputTokens: 16_384, totalTokens: 33_000 }
      const generate = vi.fn(async () => ({ candidate: validCourseLearningPackage, usage }))
      const worker = courseProcessor(generate)
      expect(await worker.process({ generationRunId })).toMatchObject({ status: 'SUCCEEDED' })
      expect(await worker.process({ generationRunId })).toMatchObject({
        status: 'SKIPPED',
        reason: 'TERMINAL',
      })
      expect(generate).toHaveBeenCalledOnce()
      const saved = await database.courseGenerationRun.findUniqueOrThrow({
        where: { id: generationRunId },
        include: { course: { include: { versions: true } } },
      })
      expect(saved.course.status).toBe('READY')
      expect(saved.course.versions).toHaveLength(1)
      expect(saved.modelAccounting).toMatchObject({
        budget: { maxTotalTokens: 32_768, maxCostMicrounits: 98_304 },
        usage,
        costMicrounits: 98_768,
        usageComplete: true,
        warnings: ['MODEL_BUDGET_EXCEEDED'],
        attempts: [{ node: 'DRAFT', errorCode: null, budgetOverruns: ['TOTAL_TOKENS', 'COST'] }],
      })
      const report = await readCourseUsage(userId)
      expect(report).toMatchObject({ runCount: 1n, successCount: 1n, incompleteUsageCount: 0n })
      expect(Number(report.totalTokens)).toBe(33_000)
      expect(Number(report.knownCostMicrounits)).toBe(98_768)
    } finally {
      await database.user.delete({ where: { id: userId } })
    }
  })

  it('Q01 rejects a damaged budget without contacting the model', async () => {
    const { plan, userId } = await createCoursePlan()
    try {
      const { readyTaskIds } = await continuousPlans.confirmPlan(plan.id, userId)
      const { generationRunId } = await continuousRequests.request(readyTaskIds[0]!, userId)
      await database.courseGenerationRun.update({
        where: { id: generationRunId },
        data: { modelAccounting: { budget: { maxCalls: 99 }, attempts: [] } },
      })
      const generate = vi.fn()
      expect(await courseProcessor(generate).process({ generationRunId })).toMatchObject({
        status: 'FAILED',
      })
      expect(generate).not.toHaveBeenCalled()
    } finally {
      await database.user.delete({ where: { id: userId } })
    }
  })

  it.each(['failure', 'interruption'] as const)(
    'Q01 counts a multi-call Run only once in M10 after %s',
    async (mode) => {
      const { plan, userId } = await createCoursePlan()
      try {
        const lifecycle = new PlanLifecycleRepository(
          database,
          undefined,
          180_000,
          'test',
          CURRENT_MODELS,
        )
        const { readyTaskIds } = await lifecycle.confirmPlan(plan.id, userId)
        const { generationRunId } = await continuousRequests.request(readyTaskIds[0]!, userId)
        const repo = new CourseGenerationRunRepository(database)
        const claim = await repo.claimForExecution(generationRunId, new Date())
        if (claim.status !== 'CLAIMED') throw new Error('Expected one claim')
        const { run } = claim
        // Exercise interruption independently of the quality decisions.
        const ledger = new CourseCallLedger(
          {
            ...run.budget,
            maxCalls: 2,
            reviewReserve: { tokens: 500, costMicrounits: 5000, timeMs: 1000 },
          },
          run.request.model.pricing!,
          run.deadlineAt,
          (snapshot) => repo.saveAccounting(run, snapshot),
        )
        await ledger.call('DRAFT', async ({ onUsage }) => {
          onUsage({ inputTokens: 200, outputTokens: 100, totalTokens: 300 })
        })
        const review = ledger.call('REVIEW', async ({ onUsage }) => {
          if (mode === 'interruption') {
            // The sweeper sees the reservation before this late reply. It must keep the draft cost.
            await database.courseGenerationRun.update({
              where: { id: generationRunId },
              data: { deadlineAt: new Date(Date.now() - 1) },
            })
            expect(await repo.timeoutExpired(10, new Date())).toContain(generationRunId)
            onUsage({ inputTokens: 999, outputTokens: 1, totalTokens: 1000 })
            return
          }
          onUsage({ inputTokens: 100, outputTokens: 50, totalTokens: 150 })
          throw new Error('private review body')
        })
        if (mode === 'failure') {
          await expect(review).rejects.toThrow('private review body')
          await repo.recordFailure(
            generationRunId,
            run.expectedVersion,
            { status: 'FAILED', code: 'INTERNAL_ERROR', message: 'Synthetic failure' },
            new Date(),
            false,
            ledger.snapshot(),
          )
        } else {
          await expect(review).rejects.toThrow('no longer owns')
        }
        const saved = await database.courseGenerationRun.findUniqueOrThrow({
          where: { id: generationRunId },
        })
        const interrupted = mode === 'interruption'
        expect(saved.status).toBe(interrupted ? 'TIMED_OUT' : 'FAILED')
        expect(saved.modelAccounting).toMatchObject({
          attempts: [
            { sequence: 1, node: 'DRAFT', costMicrounits: 800 },
            {
              sequence: 2,
              node: 'REVIEW',
              finishedAt: expect.any(String),
              costMicrounits: interrupted ? null : 400,
              errorCode: interrupted ? 'RUN_DEADLINE_EXCEEDED' : 'INTERNAL_ERROR',
            },
          ],
          usageComplete: !interrupted,
        })
        expect(JSON.stringify(saved.modelAccounting)).not.toContain('private')
        const report = await readCourseUsage(userId)
        expect(report).toMatchObject({
          runCount: 1n,
          failureCount: 1n,
          incompleteUsageCount: interrupted ? 1n : 0n,
        })
        expect(Number(report.totalTokens)).toBe(interrupted ? 300 : 450)
        expect(Number(report.knownCostMicrounits)).toBe(interrupted ? 800 : 1200)
      } finally {
        await database.user.delete({ where: { id: userId } })
      }
    },
  )

  it('atomically saves the course version and exercises, then replays without regeneration', async () => {
    const { plan, userId } = await createCoursePlan()
    try {
      const tasks = plan.stages.flatMap((stage) => stage.tasks)
      expect(tasks).toHaveLength(3)
      expect(tasks.every((task) => task.type === 'COURSE' && task.course)).toBe(true)
      expect(
        tasks.every(
          (task) => task.course?.teachingPlan === null && task.course.scenarioId === null,
        ),
      ).toBe(true)
      expect(await database.scenario.count({ where: { planId: plan.id } })).toBe(0)
      expect(
        (await new PlanRepository(database).findDetailByIdForUser(plan.id, userId))?.status,
      ).toBe('DRAFT')
      expect(await database.knowledgePoint.count({ where: { planId: plan.id } })).toBe(3)
      expect(
        await database.productEvent.count({
          where: { deduplicationKey: `plan-ready:${plan.id}`, userId },
        }),
      ).toBe(1)

      const lifecycle = new PlanLifecycleRepository(
        database,
        () => new Date(),
        180_000,
        'development',
        CURRENT_MODELS,
      )
      await lifecycle.confirmPlan(plan.id, userId)
      await lifecycle.confirmPlan(plan.id, userId)
      expect(
        await database.productEvent.count({
          where: { deduplicationKey: `plan-confirmed:${plan.id}`, userId },
        }),
      ).toBe(1)
      const firstTask = tasks[0]!.id
      const initialRun = await database.courseGenerationRun.findFirstOrThrow({
        where: { course: { task: { id: firstTask, state: 'READY' } } },
        include: { course: true },
      })
      expect(initialRun.course.status).toBe('GENERATING')
      expect(
        await database.outboxEvent.count({
          where: { aggregateId: initialRun.id, type: 'COURSE_GENERATION_REQUESTED' },
        }),
      ).toBe(1)

      const generate = vi.fn(async () => ({
        candidate: validCourseLearningPackage,
        usage: { inputTokens: 200, outputTokens: 100, totalTokens: 300 },
      }))
      const processor = courseProcessor(generate)
      expect(await processor.process({ generationRunId: initialRun.id })).toMatchObject({
        status: 'SUCCEEDED',
      })
      expect(await processor.process({ generationRunId: initialRun.id })).toMatchObject({
        status: 'SKIPPED',
        reason: 'TERMINAL',
      })
      expect(generate).toHaveBeenCalledOnce()
      expect(
        await database.productEvent.count({
          where: { deduplicationKey: `course-ready:${firstTask}`, userId, planId: plan.id },
        }),
      ).toBe(1)
      expect(
        await database.courseGenerationRun.findUniqueOrThrow({ where: { id: initialRun.id } }),
      ).toMatchObject({
        appVersion: 'development',
        pricingSnapshot: CURRENT_MODELS[0]!.pricing,
        modelAccounting: {
          usage: { inputTokens: 200, outputTokens: 100, totalTokens: 300 },
          costMicrounits: 800,
          usageComplete: true,
          warnings: [],
        },
      })
      const saved = await database.course.findUniqueOrThrow({
        where: { id: initialRun.courseId },
        include: { versions: { include: { exerciseSet: true } } },
      })
      expect(saved.status).toBe('READY')
      expect(saved.versions).toHaveLength(1)
      expect(saved.versions[0]!.content).toEqual({
        sections: JSON.parse(JSON.stringify(validCourseLearningPackage.sections)),
      })
      expect(saved.versions[0]!.exerciseSet?.body).toEqual(
        JSON.parse(JSON.stringify(validCourseLearningPackage.exercises)),
      )
      await expect(lifecycle.startTask(firstTask, userId, {})).resolves.toMatchObject({
        state: 'IN_PROGRESS',
        targetPath: null,
      })
      await expect(lifecycle.startTask(firstTask, userId, {})).resolves.toMatchObject({
        state: 'IN_PROGRESS',
      })
      expect(
        await database.productEvent.count({
          where: { deduplicationKey: `course-started:${firstTask}`, userId, planId: plan.id },
        }),
      ).toBe(1)
    } finally {
      await database.user.delete({ where: { id: userId } })
    }
  })

  it('freezes at most two related weak points and excludes mastered, unrelated, and other users', async () => {
    const { plan, userId } = await createCoursePlan()
    const otherUserId = randomUUID()
    try {
      await database.user.create({ data: { id: otherUserId } })
      await new PlanLifecycleRepository(database).confirmPlan(plan.id, userId)
      const tasks = plan.stages.flatMap((stage) => stage.tasks)
      const nextTask = tasks[1]!
      await database.task.update({ where: { id: nextTask.id }, data: { state: 'READY' } })
      const points = await database.knowledgePoint.findMany({
        where: { planId: plan.id },
        orderBy: { key: 'asc' },
      })
      const byKey = new Map(points.map((point) => [point.key, point]))
      const mastered = await database.knowledgePoint.create({
        data: {
          planId: plan.id,
          key: 'mastered-related',
          title: '已掌握关联知识',
          description: '用于验证已掌握内容不会重复进入复习。',
        },
      })
      const unrelated = await database.knowledgePoint.create({
        data: {
          planId: plan.id,
          key: 'unrelated-weak',
          title: '无关薄弱知识',
          description: '用于验证当前课程只读取直接关联的薄弱点。',
        },
      })
      byKey.set(mastered.key, mastered)
      byKey.set(unrelated.key, unrelated)
      await database.courseKnowledgePoint.createMany({
        data: [
          {
            courseId: nextTask.course!.id,
            knowledgePointId: byKey.get('vue-next-tick')!.id,
            role: 'TEACH',
          },
          {
            courseId: nextTask.course!.id,
            knowledgePointId: mastered.id,
            role: 'TEACH',
          },
        ],
      })
      const masteryRows = [
        { key: 'event-loop', level: 'WEAK', score: 40 },
        { key: 'rendering-pipeline', level: 'DEVELOPING', score: 60 },
        { key: 'vue-next-tick', level: 'WEAK', score: 20 },
        { key: mastered.key, level: 'MASTERED', score: 100 },
        { key: unrelated.key, level: 'WEAK', score: 0 },
      ] as const
      for (const row of masteryRows) {
        const knowledgePointId = byKey.get(row.key)!.id
        await database.knowledgeMastery.create({
          data: {
            userId,
            knowledgePointId,
            level: row.level,
            score: row.score,
            evidenceCount: 5,
            misconceptionTags: ['选择题概念辨析'],
          },
        })
      }
      await database.knowledgeMastery.create({
        data: {
          userId: otherUserId,
          knowledgePointId: byKey.get('event-loop')!.id,
          level: 'WEAK',
          score: 0,
          evidenceCount: 5,
        },
      })

      const accepted = await new CourseGenerationRepository(database, 300_000).request(
        nextTask.id,
        userId,
      )
      const run = await database.courseGenerationRun.findUniqueOrThrow({
        where: { id: accepted.generationRunId },
      })
      expect(run.profileSnapshot).toEqual([
        expect.objectContaining({ key: 'vue-next-tick', mastery: 'WEAK' }),
        expect.objectContaining({ key: 'event-loop', mastery: 'WEAK' }),
      ])
      expect(JSON.stringify(run.profileSnapshot)).not.toContain('mastered-related')
      expect(JSON.stringify(run.profileSnapshot)).not.toContain('unrelated-weak')
      expect(JSON.stringify(run.profileSnapshot)).not.toContain(otherUserId)

      await database.knowledgeMastery.updateMany({
        where: { userId },
        data: { level: 'MASTERED', score: 100 },
      })
      const generate = vi.fn(async (request: CourseGenerationRequest) => {
        expect(request.review).toEqual(run.profileSnapshot)
        return validCourseLearningPackage
      })
      await courseProcessor(generate).process({ generationRunId: accepted.generationRunId })
      expect(generate).toHaveBeenCalledOnce()
    } finally {
      await database.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } })
    }
  })

  it('keeps a failed course retryable without exposing a partial version', async () => {
    const { plan, userId } = await createCoursePlan()
    try {
      await new PlanLifecycleRepository(database).confirmPlan(plan.id, userId)
      const run = await database.courseGenerationRun.findFirstOrThrow({
        where: { course: { task: { stage: { planId: plan.id } } } },
        include: { course: { select: { taskId: true } } },
      })
      const invalid = structuredClone(validCourseLearningPackage)
      invalid.exercises.multipleChoice[0]!.knowledgePointId = 'unknown'
      const usage = { inputTokens: 17_000, outputTokens: 16_000, totalTokens: 33_000 }
      const worker = courseProcessor(async () => ({ candidate: invalid, usage }))
      expect(await worker.process({ generationRunId: run.id })).toMatchObject({ status: 'FAILED' })
      expect(
        await database.courseGenerationRun.findUniqueOrThrow({ where: { id: run.id } }),
      ).toMatchObject({
        errorCode: 'MODEL_OUTPUT_INVALID',
        modelAccounting: { usage, warnings: expect.arrayContaining(['MODEL_BUDGET_EXCEEDED']) },
      })
      expect(await database.courseVersion.count({ where: { courseId: run.courseId } })).toBe(0)
      expect(
        await database.course.findUniqueOrThrow({ where: { id: run.courseId } }),
      ).toMatchObject({ status: 'FAILED' })

      const accepted = await new CourseGenerationRepository(database, 300_000).request(
        run.course.taskId,
        userId,
        run.id,
      )
      expect(accepted.status).toBe('QUEUED')
      expect(
        await courseProcessor(async () => validCourseLearningPackage).process({
          generationRunId: accepted.generationRunId,
        }),
      ).toMatchObject({ status: 'SUCCEEDED' })
      expect(
        await database.course.findUniqueOrThrow({ where: { id: run.courseId } }),
      ).toMatchObject({ status: 'READY' })
    } finally {
      await database.user.delete({ where: { id: userId } })
    }
  })
})
