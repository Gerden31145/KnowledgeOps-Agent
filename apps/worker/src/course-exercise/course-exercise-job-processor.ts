import {
  CourseExerciseModelError,
  InvalidCourseExerciseAnswersError,
  buildCourseExerciseReport,
  evaluateCourseFollowUpAnswer,
  type CourseExerciseVerificationPort,
} from '@knowledgeops/agent-core'
import type {
  CourseExerciseRequestedEventPayload,
  CourseExerciseSubmissionStatus,
  CourseFollowUpEvaluation,
} from '@knowledgeops/contracts'
import { Logger } from '@nestjs/common'
import { z } from 'zod'

import { buildModelAccounting, readModelUsageFromError } from '../model-accounting.js'
import type {
  ClaimedCourseExercise,
  CourseExerciseExecutionRepository,
  CourseExerciseWriteResult,
} from './course-exercise-execution.repository.js'

export type CourseExerciseJobResult =
  | { submissionId: string; status: 'SUCCEEDED' | 'FAILED' }
  | {
      submissionId: string
      status: 'SKIPPED'
      reason: 'CONCURRENT_EXECUTION' | 'TERMINAL'
      submissionStatus: CourseExerciseSubmissionStatus
    }

export class CourseExerciseJobProcessor {
  private readonly logger = new Logger(CourseExerciseJobProcessor.name)

  constructor(
    private readonly repository: CourseExerciseExecutionRepository,
    private readonly model: CourseExerciseVerificationPort,
    private readonly timeoutMs: number,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async process(
    payload: CourseExerciseRequestedEventPayload,
    signal?: AbortSignal,
  ): Promise<CourseExerciseJobResult> {
    const claimed = await this.repository.claimForExecution(
      payload.submissionId,
      this.clock(),
      this.timeoutMs,
    )
    if (claimed.status === 'NOT_FOUND')
      throw new Error('Course exercise submission no longer exists')
    if (claimed.status === 'FAILED') return { submissionId: payload.submissionId, status: 'FAILED' }
    if (claimed.status !== 'CLAIMED') return { submissionId: payload.submissionId, ...claimed }

    const submission = claimed.submission
    const { followUp, accounting } = await this.getFeedback(submission, signal)
    let saved: CourseExerciseWriteResult
    try {
      const report = buildCourseExerciseReport(submission.exerciseSet, submission.answers, followUp)
      saved = await this.repository.recordSuccess(
        submission.submissionId,
        submission.expectedVersion,
        report,
        this.clock(),
        accounting,
      )
    } catch (error: unknown) {
      const errorCode =
        error instanceof InvalidCourseExerciseAnswersError
          ? 'COURSE_EXERCISE_REQUEST_INVALID'
          : 'COURSE_EXERCISE_EXECUTION_FAILED'
      this.logger.warn({
        event: 'course_exercise_execution_failed',
        submissionId: submission.submissionId,
        errorCode,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      })
      saved = await this.repository.recordFailure(
        submission.submissionId,
        submission.expectedVersion,
        errorCode,
        this.clock(),
        accounting,
      )
    }
    if (saved.status === 'RECORDED')
      return { submissionId: submission.submissionId, status: saved.submissionStatus }
    return {
      submissionId: submission.submissionId,
      status: 'SKIPPED',
      reason: saved.submissionStatus === 'RUNNING' ? 'CONCURRENT_EXECUTION' : 'TERMINAL',
      submissionStatus: saved.submissionStatus,
    }
  }

  private async getFeedback(submission: ClaimedCourseExercise, signal?: AbortSignal) {
    if (!submission.request) return { followUp: null, accounting: undefined }

    // 在整次提交到期前结束点评，给选择题报告留出写回时间。
    const remaining = submission.deadlineAt.getTime() - this.clock().getTime()
    const reserve = Math.min(1_000, Math.floor(this.timeoutMs / 5))
    const timeout = AbortSignal.timeout(Math.max(1, remaining - reserve))
    const feedbackSignal = signal ? AbortSignal.any([timeout, signal]) : timeout
    let usage: Parameters<typeof buildModelAccounting>[0] = null
    let followUp: CourseFollowUpEvaluation | null = null
    let onAbort: () => void = () => {}
    const cancelled = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(feedbackSignal.reason)
    })
    try {
      feedbackSignal.throwIfAborted()
      feedbackSignal.addEventListener('abort', onAbort, { once: true })
      followUp = await Promise.race([
        evaluateCourseFollowUpAnswer(this.model, submission.request, {
          signal: feedbackSignal,
          onUsage: (value) => {
            usage = value
          },
        }),
        cancelled,
      ])
    } catch (error: unknown) {
      usage ??= readModelUsageFromError(error)
      const modelCause = error instanceof CourseExerciseModelError ? error.cause : null
      this.logger.warn({
        event: 'course_exercise_feedback_unavailable',
        submissionId: submission.submissionId,
        errorName: error instanceof Error ? error.name : 'UnknownError',
        modelErrorCode: error instanceof CourseExerciseModelError ? error.code : null,
        outputMetadata: error instanceof CourseExerciseModelError ? error.outputMetadata : null,
        validationIssues:
          modelCause instanceof z.core.$ZodError
            ? modelCause.issues.map((issue) => ({ code: issue.code, path: issue.path.join('.') }))
            : null,
      })
    } finally {
      feedbackSignal.removeEventListener('abort', onAbort)
    }
    return { followUp, accounting: buildModelAccounting(usage, submission.pricing) }
  }
}
