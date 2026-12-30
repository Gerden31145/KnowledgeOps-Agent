import {
  InvalidCourseGenerationRequestError,
  courseContextSnapshotSchema,
  type CourseGenerationOutput,
} from '@knowledgeops/agent-core'
import type { PlanGenerationRunState } from '@knowledgeops/contracts'
import { recordProductEvent, type DatabaseClient } from '@knowledgeops/database'

import { buildModelAccounting, type ModelAccounting } from '../model-accounting.js'
import { json } from './course-generation-run.repository.js'
import { CourseCallError, passedCourseReview } from './course-call-ledger.js'

export interface FinalizeCourseGenerationRunCommand {
  candidate: CourseGenerationOutput
  expectedRunVersion: number
  finishedAt: Date
  generationRunId: string
  accounting?: ModelAccounting
}

export type FinalizeCourseGenerationRunResult =
  | { status: 'FINALIZED'; courseVersionId: string }
  | { status: 'SKIPPED'; runStatus: PlanGenerationRunState }

export class FinalizeCourseGenerationRun {
  constructor(
    private readonly database: DatabaseClient,
    private readonly appVersion = 'development',
  ) {}

  async execute(
    command: FinalizeCourseGenerationRunCommand,
  ): Promise<FinalizeCourseGenerationRunResult> {
    return this.database.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM course_generation_runs WHERE id = ${command.generationRunId}::uuid FOR UPDATE`
      const run = await tx.courseGenerationRun.findUnique({
        where: { id: command.generationRunId },
        select: {
          status: true,
          version: true,
          deadlineAt: true,
          contextSnapshot: true,
          modelAccounting: true,
          courseId: true,
          course: {
            select: {
              task: {
                select: {
                  id: true,
                  stage: {
                    select: { plan: { select: { id: true, goal: { select: { userId: true } } } } },
                  },
                },
              },
              versions: { select: { version: true }, orderBy: { version: 'desc' }, take: 1 },
            },
          },
        },
      })
      if (
        !run ||
        run.status !== 'RUNNING' ||
        run.version !== command.expectedRunVersion ||
        run.deadlineAt <= command.finishedAt
      )
        return { status: 'SKIPPED', runStatus: run?.status ?? 'FAILED' }

      const reviewRequired =
        run.contextSnapshot !== null &&
        courseContextSnapshotSchema.parse(run.contextSnapshot).reviewPolicy
      if (reviewRequired && !passedCourseReview(run.modelAccounting))
        throw new CourseCallError('COURSE_REVIEW_REQUIRED')

      // Serialize publication with archiving, including an archive during the model call.
      const [plan] = await tx.$queryRaw<{ status: string }[]>`
        SELECT status FROM plans WHERE id = ${run.course.task.stage.plan.id}::uuid FOR SHARE
      `
      if (plan?.status !== 'ACTIVE') throw new InvalidCourseGenerationRequestError()
      if (run.deadlineAt <= new Date()) throw new Error('Publication deadline exceeded')

      const courseVersion = await tx.courseVersion.create({
        data: {
          courseId: run.courseId,
          generationRunId: command.generationRunId,
          version: (run.course.versions[0]?.version ?? 0) + 1,
          content: json({ sections: command.candidate.sections }),
          ...('teachingSummary' in command.candidate
            ? { teachingSummary: command.candidate.teachingSummary }
            : {}),
          exerciseSet: { create: { body: json(command.candidate.exercises) } },
        },
      })
      await tx.courseGenerationRun.update({
        where: { id: command.generationRunId },
        data: {
          status: 'SUCCEEDED',
          version: { increment: 1 },
          errorCode: null,
          errorMessage: null,
          finishedAt: command.finishedAt,
          appVersion: this.appVersion,
          // Keep the exact ledger checked above. A caller cannot replace its review decision.
          ...(!reviewRequired
            ? { modelAccounting: command.accounting ?? buildModelAccounting(null, null) }
            : {}),
          course: { update: { status: 'READY' } },
        },
      })
      await recordProductEvent(tx, {
        eventName: 'course_ready',
        userId: run.course.task.stage.plan.goal.userId,
        planId: run.course.task.stage.plan.id,
        taskId: run.course.task.id,
        appVersion: this.appVersion,
        occurredAt: command.finishedAt,
        deduplicationKey: `course-ready:${run.course.task.id}`,
      })
      return { status: 'FINALIZED', courseVersionId: courseVersion.id }
    })
  }
}
