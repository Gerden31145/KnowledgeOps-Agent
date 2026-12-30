import {
  CourseGenerationModelError,
  InvalidCourseGenerationOutputError,
  generateCourseCandidate,
  type CourseGenerationPort,
  type LangChainCourseReviewer,
  type LangChainCourseRepairer,
} from '@knowledgeops/agent-core'
import {
  isPlanGenerationRunTerminalState,
  type CourseGenerationRequestedEventPayload,
  type PlanGenerationRunState,
} from '@knowledgeops/contracts'

import { CourseCallError, CourseCallLedger, courseErrorCode } from './course-call-ledger.js'
import {
  CourseGenerationRunRepository,
  type ClaimedCourseGenerationRun,
} from './course-generation-run.repository.js'
import { FinalizeCourseGenerationRun } from './finalize-course-generation-run.js'

export type CourseGenerationJobResult =
  | { generationRunId: string; courseVersionId: string; status: 'SUCCEEDED' }
  | { generationRunId: string; status: 'FAILED' | 'TIMED_OUT' }
  | {
      generationRunId: string
      status: 'SKIPPED'
      reason: 'CONCURRENT_EXECUTION' | 'TERMINAL'
      runStatus: PlanGenerationRunState
    }

export class CourseGenerationJobProcessor {
  constructor(
    private readonly repository: CourseGenerationRunRepository,
    private readonly generator: CourseGenerationPort,
    private readonly finalizer: FinalizeCourseGenerationRun,
    private readonly quality?: {
      reviewer: Pick<LangChainCourseReviewer, 'review'>
      repairer: Pick<LangChainCourseRepairer, 'repair'>
    },
    private readonly clock: () => Date = () => new Date(),
  ) {}

  private async prepareCandidate(
    { request, budget, reviewPolicy }: ClaimedCourseGenerationRun,
    ledger: CourseCallLedger,
    signal?: AbortSignal,
  ) {
    const quality = this.quality
    if (budget.maxCalls !== 1 && (!quality || !reviewPolicy))
      throw new CourseCallError('MODEL_CONFIGURATION_ERROR')
    const draft = await ledger.call(
      'DRAFT',
      (options) => generateCourseCandidate(this.generator, request, options),
      signal,
    )
    if (!quality || !reviewPolicy || budget.maxCalls === 1) return draft

    const review = await ledger.call(
      'REVIEW',
      async (options) => {
        const report = await quality.reviewer.review(request, draft, {
          ...options,
          reviewVersion: reviewPolicy.review,
        })
        options.onReview(report.needsRepair)
        return report
      },
      signal,
    )
    if (!review.needsRepair) return draft

    const repaired = await ledger.call(
      'REPAIR',
      (options) =>
        quality.repairer.repair(request, draft, review, {
          ...options,
          repairVersion: reviewPolicy.repair,
        }),
      signal,
    )
    await ledger.call(
      'RECHECK',
      async (options) => {
        const report = await quality.reviewer.review(request, repaired, {
          ...options,
          reviewVersion: reviewPolicy.review,
        })
        options.onReview(report.needsRepair)
        if (report.needsRepair) throw new CourseCallError('COURSE_REVIEW_REJECTED')
      },
      signal,
    )
    return repaired
  }

  async process(
    payload: CourseGenerationRequestedEventPayload,
    signal?: AbortSignal,
  ): Promise<CourseGenerationJobResult> {
    const claimed = await this.repository.claimForExecution(payload.generationRunId, this.clock())
    if (claimed.status === 'NOT_FOUND') throw new Error('Course generation run no longer exists')
    if (claimed.status === 'FAILED' || claimed.status === 'TIMED_OUT')
      return { generationRunId: payload.generationRunId, status: claimed.status }
    if (claimed.status !== 'CLAIMED')
      return { generationRunId: payload.generationRunId, ...claimed }

    const ledger = new CourseCallLedger(
      claimed.run.budget,
      claimed.run.request.model.pricing ?? null,
      claimed.run.deadlineAt,
      (accounting) => this.repository.saveAccounting(claimed.run, accounting),
      this.clock,
    )
    try {
      const candidate = await this.prepareCandidate(claimed.run, ledger, signal)
      if (signal?.aborted) throw new CourseCallError('MODEL_ABORTED')
      const finishedAt = this.clock()
      if (finishedAt >= claimed.run.deadlineAt) throw new CourseCallError('RUN_DEADLINE_EXCEEDED')
      const finalized = await this.finalizer.execute({
        candidate,
        expectedRunVersion: claimed.run.expectedVersion,
        finishedAt,
        generationRunId: claimed.run.generationRunId,
        accounting: ledger.snapshot(),
      })
      if (finalized.status === 'FINALIZED')
        return {
          generationRunId: claimed.run.generationRunId,
          courseVersionId: finalized.courseVersionId,
          status: 'SUCCEEDED',
        }
      return {
        generationRunId: claimed.run.generationRunId,
        status: 'SKIPPED',
        reason: isPlanGenerationRunTerminalState(finalized.runStatus)
          ? 'TERMINAL'
          : 'CONCURRENT_EXECUTION',
        runStatus: finalized.runStatus,
      }
    } catch (error: unknown) {
      const timedOut =
        courseErrorCode(error) === 'RUN_DEADLINE_EXCEEDED' || this.clock() >= claimed.run.deadlineAt
      const failure = timedOut
        ? { code: 'RUN_DEADLINE_EXCEEDED', message: 'Course generation exceeded its deadline' }
        : error instanceof CourseGenerationModelError
          ? { code: error.code, message: error.message, diagnostic: error.diagnostic }
          : error instanceof InvalidCourseGenerationOutputError
            ? {
                code: 'MODEL_OUTPUT_INVALID',
                message: 'Invalid course learning package',
                diagnostic: error.diagnostic,
              }
            : { code: courseErrorCode(error), message: 'Course generation could not complete' }
      const recorded = await this.repository.recordFailure(
        claimed.run.generationRunId,
        claimed.run.expectedVersion,
        { ...failure, status: timedOut ? 'TIMED_OUT' : 'FAILED' },
        this.clock(),
        false,
        ledger.snapshot(),
      )
      if (recorded.status === 'SKIPPED')
        return {
          generationRunId: claimed.run.generationRunId,
          status: 'SKIPPED',
          reason: isPlanGenerationRunTerminalState(recorded.runStatus)
            ? 'TERMINAL'
            : 'CONCURRENT_EXECUTION',
          runStatus: recorded.runStatus,
        }
      return {
        generationRunId: claimed.run.generationRunId,
        status: timedOut ? 'TIMED_OUT' : 'FAILED',
      }
    }
  }
}
