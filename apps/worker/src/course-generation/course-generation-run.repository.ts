import {
  requiresCourseContext,
  courseContextSnapshotSchema,
  courseGenerationRequestSchema,
  courseBudgetSchema,
  singleCourseBudget,
  type CourseBudget,
  type CourseGenerationRequest,
  type CourseReviewPolicy,
  type CourseOutputDiagnostic,
} from '@knowledgeops/agent-core'
import {
  isPlanGenerationRunTerminalState,
  type PlanGenerationRunState,
} from '@knowledgeops/contracts'
import { Prisma, type DatabaseClient } from '@knowledgeops/database'
import { captureNodeException } from '@knowledgeops/observability'
import { Logger } from '@nestjs/common'
import { z } from 'zod'

import {
  buildModelAccounting,
  readModelPricing,
  type ModelAccounting,
} from '../model-accounting.js'
import { closeInterruptedCall, type CourseAccounting } from './course-call-ledger.js'

const queuedAccounting = z.strictObject({
  budget: courseBudgetSchema,
  attempts: z.tuple([]),
})

export interface ClaimedCourseGenerationRun {
  budget: CourseBudget
  reviewPolicy?: CourseReviewPolicy
  deadlineAt: Date
  expectedVersion: number
  generationRunId: string
  request: CourseGenerationRequest
}

export type ClaimCourseGenerationRunResult =
  | { status: 'CLAIMED'; run: ClaimedCourseGenerationRun }
  | { status: 'NOT_FOUND' }
  | {
      status: 'SKIPPED'
      reason: 'CONCURRENT_EXECUTION' | 'TERMINAL'
      runStatus: PlanGenerationRunState
    }
  | { status: 'FAILED' | 'TIMED_OUT' }

export interface CourseGenerationRunFailure {
  code: string
  message: string
  status: 'FAILED' | 'TIMED_OUT'
  diagnostic?: CourseOutputDiagnostic | undefined
}

export class CourseGenerationRunRepository {
  private readonly logger = new Logger(CourseGenerationRunRepository.name)

  constructor(
    private readonly database: DatabaseClient,
    private readonly appVersion = 'development',
  ) {}

  async claimForExecution(
    generationRunId: string,
    now: Date,
  ): Promise<ClaimCourseGenerationRunResult> {
    const run = await this.database.courseGenerationRun.findUnique({
      where: { id: generationRunId },
      select: {
        id: true,
        status: true,
        version: true,
        deadlineAt: true,
        startedAt: true,
        modelCatalogId: true,
        modelProvider: true,
        modelName: true,
        modelReasoningEffort: true,
        pricingSnapshot: true,
        modelAccounting: true,
        promptVersion: true,
        outputSchemaVersion: true,
        profileSnapshot: true,
        contextSnapshot: true,
        course: {
          select: {
            status: true,
            task: {
              select: {
                id: true,
                title: true,
                description: true,
                estimatedMinutes: true,
                state: true,
                stage: {
                  select: {
                    plan: {
                      select: {
                        status: true,
                        goal: { select: { title: true, currentLevel: true } },
                      },
                    },
                  },
                },
              },
            },
            knowledge: {
              where: { role: 'TEACH' },
              select: {
                knowledgePoint: { select: { key: true, title: true, description: true } },
              },
            },
          },
        },
      },
    })
    if (!run) return { status: 'NOT_FOUND' }
    if (isPlanGenerationRunTerminalState(run.status))
      return { status: 'SKIPPED', reason: 'TERMINAL', runStatus: run.status }
    if (run.deadlineAt <= now) {
      await this.recordFailure(
        run.id,
        run.version,
        {
          code: 'RUN_DEADLINE_EXCEEDED',
          message: 'Course generation exceeded its persisted deadline',
          status: 'TIMED_OUT',
        },
        now,
        true,
      )
      return { status: 'TIMED_OUT' }
    }

    // A redelivery cannot tell a slow request from an interrupted one. Only
    // timeout recovery may end that Run. A retry must have its own Run ID.
    if (run.status !== 'QUEUED')
      return { status: 'SKIPPED', reason: 'CONCURRENT_EXECUTION', runStatus: run.status }

    let request: CourseGenerationRequest
    let budget: CourseBudget
    let reviewPolicy: CourseReviewPolicy | undefined
    try {
      const pricing = readModelPricing(run.pricingSnapshot)
      budget =
        run.modelAccounting === null
          ? singleCourseBudget(pricing ?? undefined)
          : queuedAccounting.parse(run.modelAccounting).budget
      const frozen = requiresCourseContext(run.promptVersion)
        ? courseContextSnapshotSchema.parse(run.contextSnapshot)
        : null
      if (frozen && frozen.course.taskId !== run.course.task.id)
        throw new Error('Course snapshot belongs to a different task')
      // A missing ledger must never downgrade an opted-in Run to draft-only.
      reviewPolicy = frozen?.reviewPolicy
      if (reviewPolicy ? budget.maxCalls !== 4 || !pricing : budget.maxCalls !== 1)
        throw new Error('Inconsistent course review policy and budget')
      request = courseGenerationRequestSchema.parse({
        generationRunId: run.id,
        model: {
          catalogId: run.modelCatalogId,
          provider: run.modelProvider,
          modelName: run.modelName,
          ...(run.modelReasoningEffort ? { reasoningEffort: run.modelReasoningEffort } : {}),
          ...(pricing ? { pricing } : {}),
          promptVersion: run.promptVersion,
          outputSchemaVersion: run.outputSchemaVersion,
        },
        goal: frozen?.goal ?? run.course.task.stage.plan.goal,
        ...(frozen ? { context: frozen.context } : {}),
        course: frozen?.course ?? {
          taskId: run.course.task.id,
          title: run.course.task.title,
          description: run.course.task.description,
          estimatedMinutes: run.course.task.estimatedMinutes,
          knowledgePoints: run.course.knowledge.map(({ knowledgePoint }) => ({
            id: knowledgePoint.key,
            title: knowledgePoint.title,
            description: knowledgePoint.description,
          })),
        },
        review: run.profileSnapshot,
      })
      if (
        run.course.task.state !== 'READY' ||
        run.course.task.stage.plan.status !== 'ACTIVE' ||
        !['PENDING', 'GENERATING', 'FAILED'].includes(run.course.status)
      )
        throw new Error('Course is not eligible for generation')
    } catch {
      await this.recordFailure(
        run.id,
        run.version,
        {
          code: 'COURSE_GENERATION_REQUEST_INVALID',
          message: 'Persisted course generation input is invalid or no longer eligible',
          status: 'FAILED',
        },
        now,
        true,
      )
      return { status: 'FAILED' }
    }

    const claimed = await this.database.courseGenerationRun.updateMany({
      where: {
        id: run.id,
        status: 'QUEUED',
        version: run.version,
        deadlineAt: { gt: now },
      },
      data: {
        status: 'RUNNING',
        startedAt: run.startedAt ?? now,
        errorCode: null,
        errorMessage: null,
        version: { increment: 1 },
      },
    })
    if (claimed.count !== 1) {
      const current = await this.database.courseGenerationRun.findUnique({
        where: { id: run.id },
        select: { status: true },
      })
      if (!current) return { status: 'NOT_FOUND' }
      return {
        status: 'SKIPPED',
        reason: isPlanGenerationRunTerminalState(current.status)
          ? 'TERMINAL'
          : 'CONCURRENT_EXECUTION',
        runStatus: current.status,
      }
    }

    return {
      status: 'CLAIMED',
      run: {
        budget,
        ...(reviewPolicy ? { reviewPolicy } : {}),
        deadlineAt: run.deadlineAt,
        expectedVersion: run.version + 1,
        generationRunId: run.id,
        request,
      },
    }
  }

  async saveAccounting(run: ClaimedCourseGenerationRun, accounting: CourseAccounting) {
    const reserving = accounting.attempts.at(-1)?.finishedAt === null
    const result = await this.database.courseGenerationRun.updateMany({
      where: {
        id: run.generationRunId,
        version: run.expectedVersion,
        status: 'RUNNING',
        ...(reserving
          ? {
              deadlineAt: { gt: new Date() },
              course: { task: { stage: { plan: { status: 'ACTIVE' as const } } } },
            }
          : {}),
      },
      data: { modelAccounting: accounting },
    })
    if (result.count !== 1) throw new Error('Course generation no longer owns this run')
  }

  async recordFailure(
    generationRunId: string,
    expectedVersion: number,
    failure: CourseGenerationRunFailure,
    finishedAt: Date,
    allowQueued = false,
    accounting?: ModelAccounting,
  ): Promise<{ status: 'RECORDED' | 'SKIPPED'; runStatus: PlanGenerationRunState }> {
    const result = await this.database.$transaction(async (tx) => {
      const updated = await tx.courseGenerationRun.updateMany({
        where: {
          id: generationRunId,
          status: allowQueued ? { in: ['QUEUED', 'RUNNING'] } : 'RUNNING',
          version: expectedVersion,
        },
        data: {
          status: failure.status,
          errorCode: failure.code.slice(0, 64),
          errorMessage: failure.message.slice(0, 500),
          finishedAt,
          version: { increment: 1 },
          appVersion: this.appVersion,
          ...(accounting ? { modelAccounting: accounting } : {}),
        },
      })
      if (updated.count === 1) {
        const { modelName, modelAccounting } = await tx.courseGenerationRun.update({
          where: { id: generationRunId },
          data: { course: { update: { status: 'FAILED' } } },
          select: { modelName: true, modelAccounting: true },
        })
        const interrupted =
          !accounting && failure.status === 'TIMED_OUT'
            ? closeInterruptedCall(modelAccounting, finishedAt)
            : undefined
        if (interrupted)
          await tx.courseGenerationRun.update({
            where: { id: generationRunId },
            data: { modelAccounting: interrupted },
          })
        return { status: 'RECORDED' as const, runStatus: failure.status, modelName, interrupted }
      }
      const current = await tx.courseGenerationRun.findUnique({
        where: { id: generationRunId },
        select: { status: true },
      })
      return {
        status: 'SKIPPED' as const,
        runStatus: current?.status ?? ('FAILED' as const),
      }
    })
    // Only the writer that committed this terminal transition reports it, including timeout sweeps.
    if (result.status === 'RECORDED') {
      this.reportFailure(
        generationRunId,
        failure,
        result.modelName,
        accounting ?? result.interrupted ?? buildModelAccounting(null, null),
      )
    }
    return { status: result.status, runStatus: result.runStatus }
  }

  private reportFailure(
    generationRunId: string,
    failure: CourseGenerationRunFailure,
    model: string,
    accounting: ModelAccounting,
  ) {
    const { code: errorCode, diagnostic } = failure
    const issue = diagnostic?.schemaIssues?.[0]
    const outputTokens = accounting.usage?.outputTokens
    try {
      this.logger.error({
        event: 'course_generation_failed',
        generationRunId,
        errorCode,
        status: failure.status,
        model,
        outputTokens,
        diagnostic,
      })
    } catch {
      // A broken log sink must not prevent the independent Sentry notification.
    }
    try {
      // Never forward the provider exception, its cause chain, issue messages or response body.
      const event = new Error()
      event.name = 'CourseGenerationFailure'
      captureNodeException(event, {
        service: 'worker',
        generationRunId,
        courseFailure: {
          errorCode,
          model,
          ...(outputTokens !== undefined ? { outputTokens: String(outputTokens) } : {}),
          ...(diagnostic ? { failureType: diagnostic.failureType } : {}),
          ...(diagnostic?.finishReason ? { finishReason: diagnostic.finishReason } : {}),
          ...(issue ? { validationPath: issue.path, validationCode: issue.code } : {}),
        },
      })
    } catch {
      // The business failure has committed. Do not trigger a queue retry for a monitoring error.
    }
  }

  async timeoutExpired(limit: number, now: Date): Promise<readonly string[]> {
    const expired = await this.database.courseGenerationRun.findMany({
      where: { status: { in: ['QUEUED', 'RUNNING'] }, deadlineAt: { lte: now } },
      orderBy: [{ deadlineAt: 'asc' }, { id: 'asc' }],
      take: limit,
      select: { id: true, version: true },
    })
    const completed: string[] = []
    for (const run of expired) {
      const result = await this.recordFailure(
        run.id,
        run.version,
        {
          code: 'RUN_DEADLINE_EXCEEDED',
          message: 'Course generation exceeded its persisted deadline',
          status: 'TIMED_OUT',
        },
        now,
        true,
      )
      if (result.status === 'RECORDED') completed.push(run.id)
    }
    return completed
  }
}

export function json(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue
}
