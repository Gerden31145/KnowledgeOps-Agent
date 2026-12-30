import {
  CourseGenerationModelError,
  InvalidCourseGenerationOutputError,
  InvalidCourseGenerationRequestError,
  courseBudgetSchema,
  modelUsageSchema,
  type CourseBudget,
  type ModelUsage,
} from '@knowledgeops/agent-core'
import type { ModelPricing } from '@knowledgeops/contracts'
import { z } from 'zod'

import {
  buildModelAccounting,
  modelAccountingSchema,
  readModelUsageFromError,
} from '../model-accounting.js'

const nodes = ['DRAFT', 'REVIEW', 'REPAIR', 'RECHECK'] as const
const attemptSchema = z.strictObject({
  sequence: z.number().int().positive(),
  node: z.enum(nodes),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  usage: modelUsageSchema.nullable(),
  costMicrounits: z.number().int().nonnegative().nullable(),
  budgetOverruns: z.array(z.enum(['TOTAL_TOKENS', 'OUTPUT_TOKENS', 'COST'])).default([]),
  errorCode: z.string().nullable(),
  needsRepair: z.boolean().optional(),
})
type Attempt = z.infer<typeof attemptSchema>
const ledgerSchema = modelAccountingSchema.extend({
  budget: courseBudgetSchema,
  attempts: z.array(attemptSchema).max(4),
})
export type CourseAccounting = z.infer<typeof ledgerSchema>

// The final transaction reads this from the locked Run, never from a model response.
export function passedCourseReview(value: unknown) {
  const result = ledgerSchema.safeParse(value)
  if (!result.success || result.data.budget.maxCalls !== 4) return false
  const { attempts } = result.data
  if (
    attempts.some(
      (a, i) =>
        a.sequence !== i + 1 || a.node !== nodes[i] || !a.finishedAt || a.errorCode !== null,
    )
  )
    return false
  return (
    (attempts.length === 2 && attempts[1]?.needsRepair === false) ||
    (attempts.length === 4 &&
      attempts[1]?.needsRepair === true &&
      attempts[3]?.needsRepair === false)
  )
}

export class CourseCallError extends Error {
  constructor(readonly code: string) {
    super(code)
  }
}

export function courseErrorCode(error: unknown) {
  if (error instanceof CourseCallError || error instanceof CourseGenerationModelError)
    return error.code
  if (error instanceof InvalidCourseGenerationOutputError) return 'MODEL_OUTPUT_INVALID'
  if (error instanceof InvalidCourseGenerationRequestError)
    return 'COURSE_GENERATION_REQUEST_INVALID'
  return 'INTERNAL_ERROR'
}

// A crash can leave the last reservation unsettled. The timeout writer owns the
// terminal transition and must not replace earlier known charges with zero.
export function closeInterruptedCall(value: unknown, now: Date) {
  const parsed = ledgerSchema.safeParse(value)
  if (!parsed.success) return
  const last = parsed.data.attempts.at(-1)
  if (!last || last.finishedAt) return
  last.errorCode = 'RUN_DEADLINE_EXCEEDED'
  last.finishedAt = now.toISOString()
  last.durationMs = Math.max(0, now.getTime() - Date.parse(last.startedAt))
  return parsed.data
}

interface CallOptions {
  signal: AbortSignal
  maxOutputTokens: number
  onUsage: (usage: ModelUsage | null) => void
  onReview: (needsRepair: boolean) => void
}

export class CourseCallLedger {
  private readonly attempts: Attempt[] = []
  constructor(
    private readonly budget: CourseBudget,
    private readonly pricing: ModelPricing | null,
    private readonly deadlineAt: Date,
    private readonly save: (accounting: CourseAccounting) => Promise<void>,
    private readonly clock: () => Date = () => new Date(),
  ) {
    courseBudgetSchema.parse(budget)
  }

  // M10 reads only the top-level subtotal, once per Run. Never sum unknown
  // attempts as zero or round all calls together.
  snapshot(): CourseAccounting {
    const known = this.attempts.flatMap((a) => (a.usage ? [a.usage] : []))
    const usage = known.length
      ? {
          inputTokens: known.reduce((n, usage) => n + usage.inputTokens, 0),
          outputTokens: known.reduce((n, usage) => n + usage.outputTokens, 0),
          totalTokens: known.reduce((n, usage) => n + usage.totalTokens, 0),
        }
      : null
    const charges = this.attempts.flatMap((a) =>
      a.costMicrounits === null ? [] : [a.costMicrounits],
    )
    const cost = charges.length ? charges.reduce((a, b) => a + b, 0) : null
    const warnings = new Set<CourseAccounting['warnings'][number]>()
    if (!usage || known.length !== this.attempts.length) warnings.add('MODEL_USAGE_UNKNOWN')
    if (!this.pricing) warnings.add('MODEL_PRICING_UNKNOWN')
    const overflow = usage && !Number.isSafeInteger(usage.totalTokens)
    const invalidCost = cost !== null && !Number.isSafeInteger(cost)
    if (overflow || invalidCost || (this.pricing && charges.length < known.length))
      warnings.add('MODEL_ACCOUNTING_INVALID')
    // An overrun with known usage still counts as complete in the M10 report.
    const usageComplete = warnings.size === 0
    if (this.attempts.some((attempt) => attempt.budgetOverruns.length))
      warnings.add('MODEL_BUDGET_EXCEEDED')
    return {
      budget: this.budget,
      pricing: this.pricing,
      attempts: this.attempts.map((a) => ({ ...a, budgetOverruns: [...a.budgetOverruns] })),
      usage: overflow ? null : usage,
      costMicrounits: invalidCost ? null : cost,
      usageComplete,
      warnings: [...warnings],
    }
  }

  private allowance(node: Attempt['node'], startedAt: Date) {
    const before = this.snapshot()
    const { maxCalls, maxTotalTokens, maxCostMicrounits, reviewReserve } = this.budget
    const index = this.attempts.length
    if (index >= maxCalls) throw new CourseCallError('MODEL_CALL_LIMIT_EXCEEDED')
    const previous = this.attempts.at(-1)
    if (node !== nodes[index] || (previous && (!previous.finishedAt || previous.errorCode)))
      throw new CourseCallError('MODEL_STEP_INVALID')
    if (!this.pricing && (maxCostMicrounits !== null || reviewReserve))
      throw new CourseCallError('MODEL_PRICING_UNKNOWN')
    if (index && !before.usageComplete) throw new CourseCallError(before.warnings[0]!)
    // Do not spend again if the provider ignored the requested output cap.
    // A draft that only dipped into the reserve can still be reviewed with the balance.
    if (previous?.budgetOverruns.includes('OUTPUT_TOKENS'))
      throw new CourseCallError('MODEL_BUDGET_EXCEEDED')
    const reserve = node === 'DRAFT' || node === 'REPAIR' ? reviewReserve : null
    const cutoff = this.deadlineAt.getTime() - (reserve?.timeMs ?? 0)
    const tokens = maxTotalTokens - (reserve?.tokens ?? 0) - (before.usage?.totalTokens ?? 0)
    const cost =
      maxCostMicrounits === null
        ? null
        : maxCostMicrounits - (reserve?.costMicrounits ?? 0) - (before.costMicrounits ?? 0)
    if (startedAt >= this.deadlineAt) throw new CourseCallError('RUN_DEADLINE_EXCEEDED')
    // The adapter can cap output only. Actual input and cost must also be checked on return.
    let maxOutputTokens = Math.min(this.budget.maxOutputTokens, tokens)
    if (cost !== null && this.pricing) {
      const { inputMicrounitsPerMillionTokens: input, outputMicrounitsPerMillionTokens: output } =
        this.pricing
      if (cost < 0 || (cost === 0 && (input > 0 || output > 0)))
        throw new CourseCallError('MODEL_BUDGET_EXCEEDED')
      if (output > 0)
        maxOutputTokens = Math.min(
          maxOutputTokens,
          Number((BigInt(cost) * 1_000_000n) / BigInt(output)),
        )
    }
    if (startedAt.getTime() >= cutoff || maxOutputTokens <= 0)
      throw new CourseCallError('MODEL_BUDGET_EXCEEDED')
    return { cutoff, tokens, cost, maxOutputTokens }
  }

  async call<T>(
    node: Attempt['node'],
    invoke: (options: CallOptions) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (signal?.aborted) throw new CourseCallError('MODEL_ABORTED')
    const startedAt = this.clock()
    const { cutoff, tokens, cost, maxOutputTokens } = this.allowance(node, startedAt)
    const attempt: Attempt = {
      sequence: this.attempts.length + 1,
      node,
      startedAt: startedAt.toISOString(),
      finishedAt: null,
      durationMs: null,
      usage: null,
      costMicrounits: null,
      budgetOverruns: [],
      errorCode: null,
    }
    this.attempts.push(attempt)
    try {
      await this.save(this.snapshot())
    } catch (error) {
      this.attempts.pop()
      throw error
    }
    const ms = cutoff - this.clock().getTime()
    const timeout = AbortSignal.timeout(Math.max(1, ms))
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
    const abortError = () =>
      new CourseCallError(
        this.clock() >= this.deadlineAt || (timeout.aborted && cutoff === this.deadlineAt.getTime())
          ? 'RUN_DEADLINE_EXCEEDED'
          : signal?.aborted
            ? 'MODEL_ABORTED'
            : 'MODEL_BUDGET_EXCEEDED',
      )
    let onAbort = () => {}
    try {
      if (ms <= 0 || combined.aborted) throw abortError()
      const cancelled = new Promise<never>((_, reject) => {
        onAbort = () => reject(abortError())
        combined.addEventListener('abort', onAbort, { once: true })
      })
      const result = await Promise.race([
        invoke({
          signal: combined,
          maxOutputTokens,
          onReview: (needsRepair) => {
            if (!attempt.finishedAt && (node === 'REVIEW' || node === 'RECHECK'))
              attempt.needsRepair = needsRepair
          },
          onUsage: (value) => {
            if (!attempt.finishedAt) attempt.usage = modelUsageSchema.safeParse(value).data ?? null
          },
        }),
        cancelled,
      ])
      if (combined.aborted || this.clock().getTime() >= cutoff) throw abortError()
      const accounting = buildModelAccounting(attempt.usage, this.pricing)
      if (accounting.warnings.includes('MODEL_ACCOUNTING_INVALID'))
        throw new CourseCallError('MODEL_ACCOUNTING_INVALID')
      return result
    } catch (error) {
      attempt.usage ??= readModelUsageFromError(error)
      const failure = combined.aborted || this.clock().getTime() >= cutoff ? abortError() : error
      attempt.errorCode = courseErrorCode(failure)
      throw failure
    } finally {
      combined.removeEventListener('abort', onAbort)
      const finishedAt = this.clock()
      attempt.finishedAt = finishedAt.toISOString()
      attempt.durationMs = Math.max(0, finishedAt.getTime() - startedAt.getTime())
      attempt.costMicrounits = buildModelAccounting(attempt.usage, this.pricing).costMicrounits
      // Record actual spend even for rejected responses, without masking their original error.
      if (attempt.usage && attempt.usage.totalTokens > tokens)
        attempt.budgetOverruns.push('TOTAL_TOKENS')
      if (attempt.usage && attempt.usage.outputTokens > maxOutputTokens)
        attempt.budgetOverruns.push('OUTPUT_TOKENS')
      if (cost !== null && attempt.costMicrounits !== null && attempt.costMicrounits > cost)
        attempt.budgetOverruns.push('COST')
      await this.save(this.snapshot())
    }
  }
}
