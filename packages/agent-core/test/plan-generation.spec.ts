import { describe, expect, it } from 'vitest'

import {
  InvalidPlanGenerationOutputError,
  InvalidPlanGenerationRequestError,
  SCENARIO_PLAN_VERSIONS,
  generatePlanCandidate,
  planGenerationOutputSchema,
  planGenerationRequestSchema,
  type PlanGenerationPort,
} from '../src/index.js'
import {
  scenarioPlan,
  validPlanGenerationOutput,
  validPlanGenerationRequest,
} from './fixtures/plan-generation.js'

describe('plan generation domain contract', () => {
  const request = {
    ...validPlanGenerationRequest,
    model: { ...validPlanGenerationRequest.model, ...SCENARIO_PLAN_VERSIONS },
  }
  it('rejects mismatched versions before calling the model and never falls back between shapes', async () => {
    let calls = 0
    const port = {
      generate: async () => {
        calls++
        return validPlanGenerationOutput
      },
    }
    await expect(
      generatePlanCandidate(port, {
        ...request,
        model: { ...request.model, promptVersion: 'plan-generation-v3' },
      }),
    ).rejects.toBeInstanceOf(InvalidPlanGenerationRequestError)
    expect(calls).toBe(0)
    await expect(generatePlanCandidate(port, request)).rejects.toBeInstanceOf(
      InvalidPlanGenerationOutputError,
    )
    await expect(
      generatePlanCandidate({ generate: async () => scenarioPlan() }, validPlanGenerationRequest),
    ).rejects.toBeInstanceOf(InvalidPlanGenerationOutputError)
  })

  it.each([
    [
      'unknown scenario',
      (plan) => {
        plan.stages[0]!.tasks[0]!.teaching.scenarioId = 'missing'
      },
    ],
    [
      'duplicate scenario',
      (plan) => {
        plan.scenarios.push(plan.scenarios[0]!)
      },
    ],
    [
      'unused scenario',
      (plan) => {
        plan.scenarios.push({ id: 'extra', description: 'extra' })
      },
    ],
    [
      'empty problem',
      (plan) => {
        plan.stages[0]!.tasks[0]!.teaching.problem = '  '
      },
    ],
    [
      'duplicate dependency',
      (plan) => {
        plan.stages[1]!.tasks[0]!.dependsOnTaskIds.push('event-loop')
      },
    ],
    [
      'missing dependency',
      (plan) => {
        plan.stages[0]!.tasks[0]!.dependsOnTaskIds.push('missing')
      },
    ],
    [
      'self dependency',
      (plan) => {
        plan.stages[0]!.tasks[0]!.dependsOnTaskIds.push('event-loop')
      },
    ],
    [
      'too few courses',
      (plan) => {
        plan.stages.pop()
      },
    ],
  ] satisfies [string, (plan: ReturnType<typeof scenarioPlan>) => void][])(
    'rejects %s in v4',
    async (_, mutate) => {
      const plan = scenarioPlan()
      mutate(plan)
      await expect(
        generatePlanCandidate({ generate: async () => plan }, request),
      ).rejects.toBeInstanceOf(InvalidPlanGenerationOutputError)
    },
  )
  it('rejects a course without knowledge points at the model port boundary', async () => {
    const incomplete = structuredClone(validPlanGenerationOutput)
    Object.assign(incomplete.stages[0]!.tasks[0]!, { knowledgePoints: [] })
    await expect(
      generatePlanCandidate({ generate: async () => incomplete }, validPlanGenerationRequest),
    ).rejects.toBeInstanceOf(InvalidPlanGenerationOutputError)
  })

  it('accepts a bounded course plan and a future goal deadline', () => {
    expect(planGenerationRequestSchema.parse(validPlanGenerationRequest)).toEqual(
      validPlanGenerationRequest,
    )
    expect(planGenerationOutputSchema.parse(validPlanGenerationOutput)).toEqual(
      validPlanGenerationOutput,
    )
  })

  it('rejects a stale or overlong goal date at the model port boundary', () => {
    for (const deadline of ['2026-08-10', '2026-08-09', '2026-11-09']) {
      const result = planGenerationRequestSchema.safeParse({
        ...validPlanGenerationRequest,
        goal: { ...validPlanGenerationRequest.goal, deadline },
      })
      expect(result.success).toBe(false)
      if (!result.success)
        expect(result.error.issues.some((issue) => issue.path.join('.') === 'goal.deadline')).toBe(
          true,
        )
    }
  })

  it('rejects fewer than three or more than eight courses in total', () => {
    const oneTask = {
      stages: [
        {
          ...validPlanGenerationOutput.stages[0],
          tasks: [validPlanGenerationOutput.stages[0].tasks[0]],
        },
      ],
    }
    const nineTasks = {
      stages: [
        {
          ...validPlanGenerationOutput.stages[0],
          tasks: Array.from({ length: 9 }, (_, index) => ({
            ...validPlanGenerationOutput.stages[0].tasks[0],
            id: `task-${index + 1}`,
          })),
        },
      ],
    }
    expect(planGenerationOutputSchema.safeParse(oneTask).success).toBe(false)
    expect(planGenerationOutputSchema.safeParse(nineTasks).success).toBe(false)
  })

  it('rejects conflicting definitions for a reused knowledge point ID', () => {
    const conflicting = structuredClone(validPlanGenerationOutput)
    const task = conflicting.stages[0]!.tasks[1]!
    Object.assign(task, {
      knowledgePoints: task.knowledgePoints.map((point, index) =>
        index === 0 ? { ...point, title: '不同的事件循环定义' } : point,
      ),
    })
    expect(planGenerationOutputSchema.safeParse(conflicting).success).toBe(false)
  })

  it('does not allow the new generation entry to produce legacy note tasks', async () => {
    const legacy = structuredClone(validPlanGenerationOutput)
    Object.assign(legacy.stages[0].tasks[0], { type: 'MARKDOWN_NOTE' })
    await expect(
      generatePlanCandidate({ generate: async () => legacy }, validPlanGenerationRequest),
    ).rejects.toBeInstanceOf(InvalidPlanGenerationOutputError)
  })

  it('makes Fake and production adapters pass through the same validation boundary', async () => {
    const validFake: PlanGenerationPort = { generate: async () => validPlanGenerationOutput }
    const invalidFake: PlanGenerationPort = { generate: async () => ({ stages: [] }) }
    await expect(generatePlanCandidate(validFake, validPlanGenerationRequest)).resolves.toEqual(
      validPlanGenerationOutput,
    )
    await expect(
      generatePlanCandidate(invalidFake, validPlanGenerationRequest),
    ).rejects.toBeInstanceOf(InvalidPlanGenerationOutputError)
    await expect(
      generatePlanCandidate(validFake, {
        ...validPlanGenerationRequest,
        goal: { ...validPlanGenerationRequest.goal, deadline: '2026-08-10' },
      }),
    ).rejects.toBeInstanceOf(InvalidPlanGenerationRequestError)
  })
})
