import { describe, expect, it } from 'vitest'

import { planCollectionResponseSchema } from '../src/index.js'

const goalId = 'fedfb2e2-8f0e-4830-8240-f198cecabd95'
const planId = '1e3d67ef-0353-413a-a921-a837e0c6fd75'
const taskId = 'b2d6af47-6f36-4051-880c-58fa486020f8'
const runId = '2359b0ab-c51e-40df-ac45-7e52e79c8380'

describe('plan collection HTTP contract', () => {
  it('keeps multiple plans and resumable generation inputs separate', () => {
    const response = planCollectionResponseSchema.parse({
      plans: [
        {
          id: planId,
          version: 1,
          status: 'ACTIVE',
          confirmedAt: '2026-11-30T08:00:00.000Z',
          goal: {
            id: goalId,
            title: '学习浏览器渲染',
            deadline: '2026-12-31',
            weeklyMinutes: 600,
          },
          completedTasks: 1,
          totalTasks: 3,
          currentTask: { id: taskId, title: '理解渲染流水线', state: 'IN_PROGRESS' },
        },
      ],
      resumableGoals: [
        {
          goal: {
            id: runId,
            title: '学习 TypeScript',
            currentLevel: '熟悉 JavaScript',
            deadline: '2026-12-31',
            weeklyMinutes: 300,
          },
          run: { id: runId, status: 'QUEUED', modelId: 'model-a' },
        },
      ],
    })

    expect(response.plans).toHaveLength(1)
    expect(response.resumableGoals[0]?.run?.id).toBe(runId)
  })

  it('accepts a saved goal without a run and rejects hidden persistence fields', () => {
    const input = {
      plans: [],
      resumableGoals: [
        {
          goal: {
            id: goalId,
            title: '学习 CSS',
            currentLevel: '熟悉 HTML',
            deadline: '2026-12-31',
            weeklyMinutes: 300,
          },
          run: null,
        },
      ],
    }
    expect(planCollectionResponseSchema.parse(input)).toEqual(input)
    expect(() =>
      planCollectionResponseSchema.parse({ ...input, databaseUrl: 'must-not-leak' }),
    ).toThrow()
  })
})
