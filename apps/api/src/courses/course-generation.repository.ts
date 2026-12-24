import {
  CONTINUOUS_COURSE_VERSIONS,
  COURSE_REVIEW_POLICY,
  courseContextSnapshotSchema,
  courseGenerationRequestSchema,
  singleCourseBudget,
  reviewedCourseBudget,
} from '@knowledgeops/agent-core'
import {
  COURSE_GENERATION_OUTPUT_SCHEMA_VERSION,
  COURSE_GENERATION_PROMPT_VERSION,
  courseGenerationRequestedEventPayloadSchema,
  isPlanGenerationRunTerminalState,
  type CourseGenerationAcceptedResponse,
} from '@knowledgeops/contracts'
import { Prisma, type DatabaseClient } from '@knowledgeops/database'
import { randomUUID } from 'node:crypto'

import type { ApiEnvironment } from '../config/environment.js'
import { readPlanGenerationModelPricing } from '../plan-generation/plan-generation-model-catalog.js'
import {
  InvalidPlanLifecycleStateError,
  TaskNotFoundError,
} from '../plans/plan-lifecycle.errors.js'
import { readCourseRoute } from './course-context.js'

export async function requestCourseGenerationForTask(
  tx: Prisma.TransactionClient,
  taskId: string,
  now: Date,
  timeoutMs: number,
  retryOfRunId?: string,
  models: ApiEnvironment['PLAN_GENERATION_MODELS_JSON'] = [],
  continuous = false,
  reviewEnabled = false,
): Promise<CourseGenerationAcceptedResponse> {
  const task = await tx.task.findUnique({
    where: { id: taskId },
    select: {
      id: true,
      title: true,
      description: true,
      estimatedMinutes: true,
      type: true,
      state: true,
      course: {
        select: {
          id: true,
          status: true,
          teachingPlan: true,
          scenario: { select: { id: true, planId: true, description: true } },
          knowledge: {
            where: { role: 'TEACH' },
            select: {
              knowledgePointId: true,
              knowledgePoint: {
                select: { planId: true, key: true, title: true, description: true },
              },
            },
          },
        },
      },
      stage: {
        select: {
          title: true,
          plan: {
            select: {
              id: true,
              status: true,
              goal: { select: { userId: true, title: true, currentLevel: true } },
              generationRun: {
                select: {
                  modelCatalogId: true,
                  modelProvider: true,
                  modelName: true,
                  modelReasoningEffort: true,
                },
              },
            },
          },
        },
      },
    },
  })
  if (!task || task.type !== 'COURSE' || !task.course) throw new TaskNotFoundError()
  if (task.stage.plan.status !== 'ACTIVE' || task.state !== 'READY')
    throw new InvalidPlanLifecycleStateError(
      'Only an unlocked course in the active plan can be generated',
    )
  if (task.course.status === 'READY')
    throw new InvalidPlanLifecycleStateError('The course learning package is already ready')

  const active = await tx.courseGenerationRun.findFirst({
    where: { courseId: task.course.id, status: { in: ['QUEUED', 'RUNNING'] } },
    select: { id: true, status: true },
  })
  if (active)
    return {
      generationRunId: active.id,
      status: active.status === 'RUNNING' ? 'RUNNING' : 'QUEUED',
    }

  if (retryOfRunId) {
    const retry = await tx.courseGenerationRun.findFirst({
      where: { id: retryOfRunId, courseId: task.course.id },
      select: { status: true },
    })
    if (!retry || !isPlanGenerationRunTerminalState(retry.status) || retry.status === 'SUCCEEDED')
      throw new InvalidPlanLifecycleStateError(
        'A failed course generation run is required for retry',
      )
  }

  const { plan } = task.stage
  const { scenario, knowledge } = task.course
  if (
    (scenario && scenario.planId !== plan.id) ||
    knowledge.some((item) => item.knowledgePoint.planId !== plan.id)
  )
    throw new InvalidPlanLifecycleStateError('Course materials must belong to the current plan')
  const model = plan.generationRun
  if (!model) throw new InvalidPlanLifecycleStateError('The plan has no frozen model configuration')
  const pricing = readPlanGenerationModelPricing(models, model.modelCatalogId)
  if (
    reviewEnabled &&
    (!continuous ||
      !pricing ||
      !models.some((entry) => entry.id === model.modelCatalogId && entry.model === model.modelName))
  )
    throw new InvalidPlanLifecycleStateError('Course review requires a priced v5 model')
  const budget =
    reviewEnabled && pricing
      ? reviewedCourseBudget(pricing, timeoutMs)
      : singleCourseBudget(pricing)
  const masteries = await tx.knowledgeMastery.findMany({
    where: {
      userId: task.stage.plan.goal.userId,
      knowledgePointId: { in: task.course.knowledge.map((item) => item.knowledgePointId) },
      level: { in: ['WEAK', 'DEVELOPING'] },
    },
    orderBy: [{ score: 'asc' }, { updatedAt: 'desc' }, { knowledgePointId: 'asc' }],
    take: 2,
    select: {
      knowledgePointId: true,
      level: true,
      misconceptionTags: true,
      knowledgePoint: { select: { key: true, title: true } },
    },
  })
  const profileSnapshot = courseGenerationRequestSchema.shape.review.parse(
    masteries.map((mastery) => ({
      knowledgePointId: mastery.knowledgePointId,
      key: mastery.knowledgePoint.key,
      title: mastery.knowledgePoint.title,
      mastery: mastery.level,
      misconceptionTags: mastery.misconceptionTags,
    })),
  )
  // Only new runs read the feature flag. Workers use the versions persisted below.
  const generationInput = continuous
    ? {
        ...CONTINUOUS_COURSE_VERSIONS,
        contextSnapshot: courseContextSnapshotSchema.parse({
          ...(reviewEnabled ? { reviewPolicy: COURSE_REVIEW_POLICY } : {}),
          goal: { title: plan.goal.title, currentLevel: plan.goal.currentLevel },
          course: {
            taskId,
            title: task.title,
            description: task.description,
            estimatedMinutes: task.estimatedMinutes,
            knowledgePoints: knowledge.map(({ knowledgePoint: point }) => ({
              id: point.key,
              title: point.title,
              description: point.description,
            })),
          },
          context: {
            stage: task.stage.title,
            scenario: scenario?.description ?? null,
            teachingPlan: task.course.teachingPlan,
            ...(await readCourseRoute(tx, plan.id, taskId, scenario?.id ?? null)),
          },
        }),
      }
    : {
        promptVersion: COURSE_GENERATION_PROMPT_VERSION,
        outputSchemaVersion: COURSE_GENERATION_OUTPUT_SCHEMA_VERSION,
      }
  const generationRunId = randomUUID()
  await tx.courseGenerationRun.create({
    data: {
      id: generationRunId,
      courseId: task.course.id,
      modelCatalogId: model.modelCatalogId,
      modelProvider: model.modelProvider,
      modelName: model.modelName,
      modelReasoningEffort: model.modelReasoningEffort,
      ...(pricing ? { pricingSnapshot: pricing } : {}),
      modelAccounting: { budget, attempts: [] },
      ...generationInput,
      profileSnapshot,
      deadlineAt: new Date(now.getTime() + timeoutMs),
      queuedAt: now,
      retryOfRunId: retryOfRunId ?? null,
    },
  })
  await tx.course.update({
    where: { id: task.course.id },
    data: { status: 'GENERATING' },
  })
  const payload = courseGenerationRequestedEventPayloadSchema.parse({ generationRunId })
  await tx.outboxEvent.create({
    data: {
      type: 'COURSE_GENERATION_REQUESTED',
      aggregateId: generationRunId,
      deduplicationKey: `course-generation-requested-${generationRunId}`,
      payload,
      occurredAt: now,
      availableAt: now,
    },
  })
  return { generationRunId, status: 'QUEUED' }
}

export class CourseGenerationRepository {
  constructor(
    private readonly database: DatabaseClient,
    private readonly timeoutMs: number,
    private readonly clock: () => Date = () => new Date(),
    private readonly models: ApiEnvironment['PLAN_GENERATION_MODELS_JSON'] = [],
    private readonly continuous = false,
    private readonly reviewEnabled = false,
  ) {}

  async request(
    taskId: string,
    actorUserId: string,
    retryOfRunId?: string,
  ): Promise<CourseGenerationAcceptedResponse> {
    return this.database.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${actorUserId}::uuid FOR UPDATE`
      const owned = await tx.task.findFirst({
        where: { id: taskId, stage: { plan: { goal: { userId: actorUserId } } } },
        select: { id: true },
      })
      if (!owned) throw new TaskNotFoundError()
      return requestCourseGenerationForTask(
        tx,
        taskId,
        this.clock(),
        this.timeoutMs,
        retryOfRunId,
        this.models,
        this.continuous,
        this.reviewEnabled,
      )
    })
  }
}
