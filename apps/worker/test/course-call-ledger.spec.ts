import {
  CourseGenerationModelError,
  singleCourseBudget,
  type CourseBudget,
} from '@knowledgeops/agent-core'
import { describe, expect, it, vi } from 'vitest'
import {
  CourseCallLedger,
  type CourseAccounting,
} from '../src/course-generation/course-call-ledger.js'

const pricing = {
  currency: 'CNY' as const,
  inputMicrounitsPerMillionTokens: 1_000_000,
  outputMicrounitsPerMillionTokens: 2_000_000,
}
const budget: CourseBudget = {
  maxCalls: 4,
  maxTotalTokens: 1000,
  maxOutputTokens: 500,
  maxCostMicrounits: 2000,
  reviewReserve: { tokens: 250, costMicrounits: 400, timeMs: 1000 },
}
const usage = { inputTokens: 100, outputTokens: 50, totalTokens: 150 }

function fixture(overrides: Partial<CourseBudget> = {}) {
  let now = 0
  const saved: CourseAccounting[] = []
  const save = vi.fn(async (value: CourseAccounting) => {
    saved.push(value)
  })
  const ledger = new CourseCallLedger(
    { ...budget, ...overrides },
    pricing,
    new Date(10_000),
    save,
    () => new Date(now),
  )
  const invoke = vi.fn(async ({ onUsage }: { onUsage: (u: typeof usage) => void }) => {
    now += 100
    onUsage(usage)
    return 'private draft'
  })
  return {
    ledger,
    saved,
    save,
    invoke,
    setNow: (n: number) => {
      now = n
    },
  }
}

describe('M12 per-run course accounting', () => {
  it('reserves and settles in order without saving lesson material or resetting the budget', async () => {
    const { ledger, saved, invoke } = fixture()
    for (const node of ['DRAFT', 'REVIEW', 'REPAIR', 'RECHECK'] as const)
      await ledger.call(node, invoke)
    expect(saved).toHaveLength(8)
    expect(saved[0]).toMatchObject({
      usage: null,
      costMicrounits: null,
      usageComplete: false,
      attempts: [{ sequence: 1, node: 'DRAFT', finishedAt: null }],
    })
    expect(saved[3]).toMatchObject({
      usage: { totalTokens: 300 },
      costMicrounits: 400,
      usageComplete: true,
    })
    expect(ledger.snapshot()).toMatchObject({
      usage: { inputTokens: 400, outputTokens: 200, totalTokens: 600 },
      costMicrounits: 800,
      pricing,
      usageComplete: true,
      warnings: [],
      attempts: ['DRAFT', 'REVIEW', 'REPAIR', 'RECHECK'].map((node, i) => ({
        sequence: i + 1,
        node,
        durationMs: 100,
        usage,
        costMicrounits: 200,
        errorCode: null,
      })),
    })
    expect(JSON.stringify(saved)).not.toContain('private')
    await expect(ledger.call('RECHECK', invoke)).rejects.toMatchObject({
      code: 'MODEL_CALL_LIMIT_EXCEEDED',
    })
    expect(invoke).toHaveBeenCalledTimes(4)
  })

  it('retains the known subtotal and stops when a later call omits usage', async () => {
    const { ledger, invoke } = fixture()
    await ledger.call('DRAFT', invoke)
    await ledger.call('REVIEW', async () => null)
    await expect(ledger.call('REPAIR', invoke)).rejects.toMatchObject({
      code: 'MODEL_USAGE_UNKNOWN',
    })
    expect(ledger.snapshot()).toMatchObject({
      usage,
      costMicrounits: 200,
      usageComplete: false,
      warnings: ['MODEL_USAGE_UNKNOWN'],
    })
    expect(invoke).toHaveBeenCalledOnce()
  })

  it('includes usage from a rejected response without copying the provider error', async () => {
    const { ledger, invoke } = fixture()
    await ledger.call('DRAFT', invoke)
    await expect(
      ledger.call('REVIEW', async () => {
        throw new CourseGenerationModelError('MODEL_OUTPUT_INVALID', 'private error', { usage })
      }),
    ).rejects.toMatchObject({ code: 'MODEL_OUTPUT_INVALID' })
    expect(ledger.snapshot()).toMatchObject({
      usage: { totalTokens: 300 },
      costMicrounits: 400,
      usageComplete: true,
    })
    expect(ledger.snapshot().attempts[1]?.errorCode).toBe('MODEL_OUTPUT_INVALID')
    expect(JSON.stringify(ledger.snapshot())).not.toContain('private')
    await expect(ledger.call('REPAIR', invoke)).rejects.toMatchObject({
      code: 'MODEL_STEP_INVALID',
    })
  })

  it('limits the draft and repair so the next review has time, tokens and money', async () => {
    const { ledger, invoke } = fixture({ maxTotalTokens: 750 })
    await ledger.call('DRAFT', invoke)
    await ledger.call('REVIEW', invoke)
    await ledger.call('REPAIR', invoke)
    expect(invoke).toHaveBeenLastCalledWith(expect.objectContaining({ maxOutputTokens: 200 }))
    await ledger.call('RECHECK', invoke)
    expect(invoke).toHaveBeenLastCalledWith(expect.objectContaining({ maxOutputTokens: 300 }))
  })

  it.each([
    { maxTotalTokens: 250 },
    { maxCostMicrounits: 400 },
    { reviewReserve: { ...budget.reviewReserve!, timeMs: 10_000 } },
  ])('blocks calls before spending the review reserve (%#)', async (overrides) => {
    const { ledger, invoke, save } = fixture(overrides)
    await expect(ledger.call('DRAFT', invoke)).rejects.toMatchObject({
      code: 'MODEL_BUDGET_EXCEEDED',
    })
    expect(invoke).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })

  it.each([
    { limits: { maxTotalTokens: 399 }, overrun: 'TOTAL_TOKENS', remaining: 249 },
    { limits: { maxCostMicrounits: 599 }, overrun: 'COST', remaining: 199 },
  ])(
    'recomputes review allowance after spending part of the reserve ($overrun)',
    async ({ limits, overrun, remaining }) => {
      const { ledger, invoke, saved } = fixture(limits)
      await expect(ledger.call('DRAFT', invoke)).resolves.toBe('private draft')
      expect(saved[1]).toMatchObject({
        usage,
        costMicrounits: 200,
        usageComplete: true,
        warnings: ['MODEL_BUDGET_EXCEEDED'],
        attempts: [{ errorCode: null, budgetOverruns: [overrun] }],
      })
      await ledger.call('REVIEW', invoke)
      expect(invoke).toHaveBeenLastCalledWith(
        expect.objectContaining({ maxOutputTokens: remaining }),
      )
      expect(ledger.snapshot().warnings).toEqual(['MODEL_BUDGET_EXCEEDED'])
    },
  )

  it.each([
    { limits: { maxTotalTokens: 300 }, input: 251, overrun: 'TOTAL_TOKENS' },
    { limits: { maxCostMicrounits: 500 }, input: 401, overrun: 'COST' },
    { limits: { maxOutputTokens: 49 }, input: 100, overrun: 'OUTPUT_TOKENS' },
  ])(
    'keeps the result but blocks further calls after exceeding $overrun',
    async ({ limits, input, overrun }) => {
      const { ledger, invoke, saved } = fixture(limits)
      const result = await ledger.call('DRAFT', async ({ onUsage }) => {
        onUsage({ inputTokens: input, outputTokens: 50, totalTokens: input + 50 })
        return 'valid'
      })
      expect(result).toBe('valid')
      expect(ledger.snapshot()).toMatchObject({
        usageComplete: true,
        warnings: ['MODEL_BUDGET_EXCEEDED'],
        attempts: [{ errorCode: null, budgetOverruns: [overrun] }],
      })
      await expect(ledger.call('REVIEW', invoke)).rejects.toMatchObject({
        code: 'MODEL_BUDGET_EXCEEDED',
      })
      expect(invoke).not.toHaveBeenCalled()
      expect(saved).toHaveLength(2)
    },
  )

  it('keeps the final review at the exact limits without an overrun warning', async () => {
    const { ledger, invoke } = fixture({
      maxCalls: 2,
      maxTotalTokens: 300,
      maxCostMicrounits: 400,
      reviewReserve: { tokens: 150, costMicrounits: 200, timeMs: 1000 },
    })
    await ledger.call('DRAFT', invoke)
    await ledger.call('REVIEW', invoke)
    expect(ledger.snapshot()).toMatchObject({
      usage: { totalTokens: 300 },
      costMicrounits: 400,
      usageComplete: true,
      warnings: [],
    })
  })

  it('keeps a rejected response failed even when its usage also exceeded budget', async () => {
    const { ledger } = fixture({ maxTotalTokens: 399 })
    await expect(
      ledger.call('DRAFT', async () => {
        throw new CourseGenerationModelError('MODEL_OUTPUT_INVALID', 'invalid', { usage })
      }),
    ).rejects.toMatchObject({ code: 'MODEL_OUTPUT_INVALID' })
    expect(ledger.snapshot()).toMatchObject({
      usageComplete: true,
      warnings: ['MODEL_BUDGET_EXCEEDED'],
      attempts: [{ errorCode: 'MODEL_OUTPUT_INVALID', budgetOverruns: ['TOTAL_TOKENS'] }],
    })
  })

  it('does not issue a request on a failed reservation', async () => {
    const { ledger, save, invoke } = fixture()
    save.mockRejectedValueOnce(new Error('offline'))
    await expect(ledger.call('DRAFT', invoke)).rejects.toThrow('offline')
    expect(invoke).not.toHaveBeenCalled()
    expect(ledger.snapshot().attempts).toEqual([])
  })

  it('caps generated tokens by the money left after reserving a review', async () => {
    const { ledger, invoke } = fixture({ maxCostMicrounits: 600 })
    await ledger.call('DRAFT', invoke)
    expect(invoke).toHaveBeenCalledWith(expect.objectContaining({ maxOutputTokens: 100 }))
  })

  it('rounds each charge separately even for fractional microunits', async () => {
    const { save, invoke } = fixture()
    const ledger = new CourseCallLedger(
      budget,
      { ...pricing, inputMicrounitsPerMillionTokens: 1, outputMicrounitsPerMillionTokens: 1 },
      new Date(Date.now() + 60_000),
      save,
    )
    await ledger.call('DRAFT', invoke)
    await ledger.call('REVIEW', invoke)
    expect(ledger.snapshot().costMicrounits).toBe(2)
  })

  it('fails an in-flight call at the wall-clock deadline even when the port ignores cancellation', async () => {
    const { save } = fixture()
    const ledger = new CourseCallLedger(
      singleCourseBudget(pricing),
      pricing,
      new Date(25),
      save,
      () => new Date(0),
    )
    await expect(ledger.call('DRAFT', () => new Promise(() => {}))).rejects.toMatchObject({
      code: 'RUN_DEADLINE_EXCEEDED',
    })
    expect(ledger.snapshot()).toMatchObject({
      usageComplete: false,
      attempts: [{ errorCode: 'RUN_DEADLINE_EXCEEDED' }],
    })
  })

  it('checks the time again after a slow reservation', async () => {
    const { ledger, save, setNow, invoke } = fixture()
    save.mockImplementationOnce(async () => setNow(9000))
    await expect(ledger.call('DRAFT', invoke)).rejects.toMatchObject({
      code: 'MODEL_BUDGET_EXCEEDED',
    })
    expect(invoke).not.toHaveBeenCalled()
  })

  it('cannot start a review without frozen pricing, but legacy single calls can still report tokens', async () => {
    const { invoke, save } = fixture()
    const deadline = new Date(Date.now() + 60_000)
    const multi = new CourseCallLedger(budget, null, deadline, save)
    await expect(multi.call('DRAFT', invoke)).rejects.toMatchObject({
      code: 'MODEL_PRICING_UNKNOWN',
    })
    const single = new CourseCallLedger(singleCourseBudget(), null, deadline, save)
    await single.call('DRAFT', invoke)
    expect(single.snapshot()).toMatchObject({
      usage,
      costMicrounits: null,
      usageComplete: false,
      warnings: ['MODEL_PRICING_UNKNOWN'],
    })
  })

  it('ignores late usage after abort even if the port ignores its signal', async () => {
    const { ledger } = fixture()
    const stop = new AbortController()
    let release!: () => void
    const late = new Promise<void>((resolve) => {
      release = resolve
    })
    await expect(
      ledger.call(
        'DRAFT',
        async ({ onUsage }) => {
          stop.abort()
          await late
          onUsage(usage)
        },
        stop.signal,
      ),
    ).rejects.toMatchObject({ code: 'MODEL_ABORTED' })
    release()
    await late
    expect(ledger.snapshot()).toMatchObject({
      usage: null,
      costMicrounits: null,
      attempts: [{ errorCode: 'MODEL_ABORTED' }],
    })
  })

  it('uses one deadline for all nodes and stops before a late invocation', async () => {
    const { ledger, invoke, setNow } = fixture()
    await ledger.call('DRAFT', invoke)
    setNow(10_000)
    await expect(ledger.call('REVIEW', invoke)).rejects.toMatchObject({
      code: 'RUN_DEADLINE_EXCEEDED',
    })
    expect(invoke).toHaveBeenCalledOnce()
  })
})
