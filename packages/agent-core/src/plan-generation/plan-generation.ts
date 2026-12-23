import {
  LEARNING_GOAL_INPUT_LIMITS,
  courseKnowledgePointSchema,
  entityIdSchema,
  generatedAcceptanceCriterionSchema,
  isoDateSchema,
  markdownTargetPathSchema,
  planGenerationModelSnapshotSchema,
} from '@knowledgeops/contracts'
import { z } from 'zod'

import { unwrapModelCallResponse, type ModelUsage } from '../models/model-usage.js'

const ONE_DAY_MS = 24 * 60 * 60 * 1_000

export const PLAN_GENERATION_LIMITS = {
  stages: { min: 1, max: 3 },
  tasks: { min: 3, max: 8 },
  taskMinutes: { min: 15, max: 480 },
  knowledgePointsPerTask: { min: 1, max: 4 },
} as const

export const PLAN_GENERATION_PROMPT_VERSION = 'plan-generation-v3'
export const PLAN_GENERATION_OUTPUT_SCHEMA_VERSION = 'plan-generation-output-v3'
export const SCENARIO_PLAN_VERSIONS = {
  promptVersion: 'plan-generation-v4',
  outputSchemaVersion: 'plan-generation-output-v4',
} as const

const taskReferenceIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,63}$/)
  .describe('A temporary task ID such as task-1, unique across the whole plan')

const planGenerationGoalSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(LEARNING_GOAL_INPUT_LIMITS.title.minLength)
      .max(LEARNING_GOAL_INPUT_LIMITS.title.maxLength),
    currentLevel: z
      .string()
      .trim()
      .min(LEARNING_GOAL_INPUT_LIMITS.currentLevel.minLength)
      .max(LEARNING_GOAL_INPUT_LIMITS.currentLevel.maxLength),
    today: isoDateSchema,
    deadline: isoDateSchema,
    weeklyMinutes: z
      .number()
      .int()
      .min(LEARNING_GOAL_INPUT_LIMITS.weeklyMinutes.min)
      .max(LEARNING_GOAL_INPUT_LIMITS.weeklyMinutes.max),
  })
  .strict()
  .refine(
    ({ today, deadline }) => {
      const todayMs = Date.parse(`${today}T00:00:00.000Z`)
      const deadlineMs = Date.parse(`${deadline}T00:00:00.000Z`)
      const daysFromToday = (deadlineMs - todayMs) / ONE_DAY_MS

      return (
        daysFromToday >= 1 && daysFromToday <= LEARNING_GOAL_INPUT_LIMITS.deadline.maxDaysFromToday
      )
    },
    {
      message: `deadline must be 1-${LEARNING_GOAL_INPUT_LIMITS.deadline.maxDaysFromToday} days after today`,
      path: ['deadline'],
    },
  )

export const planGenerationRequestSchema = z
  .object({
    generationRunId: entityIdSchema,
    model: planGenerationModelSnapshotSchema,
    goal: planGenerationGoalSchema,
  })
  .strict()

const generatedTaskSchema = z
  .object({
    id: taskReferenceIdSchema,
    title: z.string().trim().min(3).max(160),
    description: z.string().trim().min(10).max(1_000),
    type: z.literal('COURSE'),
    estimatedMinutes: z
      .number()
      .int()
      .min(PLAN_GENERATION_LIMITS.taskMinutes.min)
      .max(PLAN_GENERATION_LIMITS.taskMinutes.max),
    knowledgePoints: z
      .array(courseKnowledgePointSchema)
      .min(PLAN_GENERATION_LIMITS.knowledgePointsPerTask.min)
      .max(PLAN_GENERATION_LIMITS.knowledgePointsPerTask.max),
    dependsOnTaskIds: z.array(taskReferenceIdSchema).max(PLAN_GENERATION_LIMITS.tasks.max - 1),
  })
  .strict()
  .superRefine((task, context) => {
    const ids = new Set(task.knowledgePoints.map((point) => point.id))
    if (ids.size !== task.knowledgePoints.length) {
      context.addIssue({
        code: 'custom',
        message: 'Knowledge point IDs must be unique within a course',
        path: ['knowledgePoints'],
      })
    }
  })

const legacyGeneratedTaskSchema = z
  .object({
    id: taskReferenceIdSchema,
    title: z.string().trim().min(3).max(160),
    description: z.string().trim().min(10).max(1_000),
    type: z.literal('MARKDOWN_NOTE'),
    estimatedMinutes: z.number().int().min(15).max(480),
    suggestedSteps: z.array(z.string().trim().min(3).max(240)).min(1).max(6),
    targetPath: markdownTargetPathSchema,
    acceptanceCriteria: z.array(generatedAcceptanceCriterionSchema).min(1).max(6),
    dependsOnTaskIds: z.array(taskReferenceIdSchema).max(PLAN_GENERATION_LIMITS.tasks.max - 1),
  })
  .strict()

const generatedStageSchema = z
  .object({
    title: z.string().trim().min(3).max(160),
    tasks: z
      .array(z.union([generatedTaskSchema, legacyGeneratedTaskSchema]))
      .min(1)
      .max(PLAN_GENERATION_LIMITS.tasks.max),
  })
  .strict()

const planGenerationOutputShapeSchema = z
  .object({
    stages: z
      .array(generatedStageSchema)
      .min(PLAN_GENERATION_LIMITS.stages.min)
      .max(PLAN_GENERATION_LIMITS.stages.max),
  })
  .strict()
  .refine(
    ({ stages }) => {
      const taskCount = stages.reduce((count, stage) => count + stage.tasks.length, 0)

      return (
        taskCount >= PLAN_GENERATION_LIMITS.tasks.min &&
        taskCount <= PLAN_GENERATION_LIMITS.tasks.max
      )
    },
    {
      message: `plan must contain ${PLAN_GENERATION_LIMITS.tasks.min}-${PLAN_GENERATION_LIMITS.tasks.max} tasks in total`,
      path: ['stages'],
    },
  )

export const planGenerationOutputSchema = planGenerationOutputShapeSchema.superRefine(
  (plan, context) => {
    // 1. 验证taskId全局唯一
    const taskIdSet = new Set<string>()
    plan.stages.forEach((stage, stageIndex) => {
      stage.tasks.forEach((task, taskIndex) => {
        if (taskIdSet.has(task.id))
          context.addIssue({
            code: 'custom',
            message: 'Task ID must be unique',
            path: ['stages', stageIndex, 'tasks', taskIndex, 'id'],
          })
        else taskIdSet.add(task.id)
      })
    })

    // 2. dependsOnTaskIds必须在taskId集合内
    // 3. Task 不能依赖自己的 ID
    plan.stages.forEach((stage, stageIndex) => {
      stage.tasks.forEach((task, taskIndex) => {
        task.dependsOnTaskIds.forEach((depId, depIdIndex) => {
          if (!taskIdSet.has(depId)) {
            context.addIssue({
              code: 'custom',
              message: 'dependsOnTaskIds not exist',
              path: ['stages', stageIndex, 'tasks', taskIndex, 'dependsOnTaskIds', depIdIndex],
            })
          }
          if (depId === task.id) {
            context.addIssue({
              code: 'custom',
              message: 'Cannot depend on yourself',
              path: ['stages', stageIndex, 'tasks', taskIndex, 'dependsOnTaskIds', depIdIndex],
            })
          }
        })
      })
    })

    const knowledgePoints = new Map<string, string>()
    plan.stages.forEach((stage, stageIndex) => {
      stage.tasks.forEach((task, taskIndex) => {
        if (task.type !== 'COURSE') return
        task.knowledgePoints.forEach((point, pointIndex) => {
          const definition = JSON.stringify(point)
          const previous = knowledgePoints.get(point.id)
          if (previous && previous !== definition) {
            context.addIssue({
              code: 'custom',
              message: 'A reused knowledge point ID must keep the same definition',
              path: ['stages', stageIndex, 'tasks', taskIndex, 'knowledgePoints', pointIndex],
            })
          } else knowledgePoints.set(point.id, definition)
        })
      })
    })
  },
)

const scenarioId = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)
const outlineText = z.string().trim().min(1).max(240)
export const teachingPlanSchema = z.strictObject({
  startingPoint: outlineText,
  problem: outlineText,
  expectedResult: outlineText,
  handoff: outlineText.nullable(),
})
const scenarioTaskSchema = generatedTaskSchema.safeExtend({
  teaching: teachingPlanSchema.extend({ scenarioId: scenarioId.nullable() }),
})

// safeExtend preserves the existing plan, dependency and knowledge point checks.
const scenarioStageSchema = generatedStageSchema.extend({
  tasks: z.array(scenarioTaskSchema).min(1).max(PLAN_GENERATION_LIMITS.tasks.max),
})
export const scenarioPlanOutputSchema = planGenerationOutputSchema
  .safeExtend({
    scenarios: z
      .array(z.strictObject({ id: scenarioId, description: outlineText }))
      .max(PLAN_GENERATION_LIMITS.tasks.max),
    stages: z
      .array(scenarioStageSchema)
      .min(PLAN_GENERATION_LIMITS.stages.min)
      .max(PLAN_GENERATION_LIMITS.stages.max),
  })
  .superRefine(({ scenarios, stages }, context) => {
    const declared = new Set(scenarios.map(({ id }) => id))
    if (declared.size !== scenarios.length) {
      context.addIssue({ code: 'custom', path: ['scenarios'], message: 'Duplicate scenario ID' })
    }
    const used = new Set<string>()
    stages.forEach((stage, i) => {
      stage.tasks.forEach(({ teaching, dependsOnTaskIds }, j) => {
        const path = ['stages', i, 'tasks', j]
        if (new Set(dependsOnTaskIds).size !== dependsOnTaskIds.length) {
          context.addIssue({
            code: 'custom',
            path: [...path, 'dependsOnTaskIds'],
            message: 'Duplicate dependency',
          })
        }
        if (teaching.scenarioId === null) return
        if (!declared.has(teaching.scenarioId)) {
          context.addIssue({
            code: 'custom',
            path: [...path, 'teaching', 'scenarioId'],
            message: 'Unknown scenario ID',
          })
        }
        used.add(teaching.scenarioId)
      })
    })
    scenarios.forEach(({ id }, i) => {
      if (!used.has(id)) {
        context.addIssue({ code: 'custom', path: ['scenarios', i], message: 'Unused scenario' })
      }
    })
  })

export type PlanGenerationRequest = z.infer<typeof planGenerationRequestSchema>
export type PlanGenerationOutput =
  z.infer<typeof planGenerationOutputSchema> | z.infer<typeof scenarioPlanOutputSchema>

export function planSchemaFor(
  model: Pick<PlanGenerationRequest['model'], 'promptVersion' | 'outputSchemaVersion'>,
) {
  if (
    model.promptVersion === SCENARIO_PLAN_VERSIONS.promptVersion &&
    model.outputSchemaVersion === SCENARIO_PLAN_VERSIONS.outputSchemaVersion
  )
    return scenarioPlanOutputSchema
  if (
    model.promptVersion === PLAN_GENERATION_PROMPT_VERSION &&
    model.outputSchemaVersion === PLAN_GENERATION_OUTPUT_SCHEMA_VERSION
  )
    return planGenerationOutputSchema
  return null
}

export interface PlanGenerationOptions {
  signal?: AbortSignal
  onUsage?: (usage: ModelUsage | null) => void
}

export interface PlanGenerationPort {
  generate(request: PlanGenerationRequest, options?: PlanGenerationOptions): Promise<unknown>
}

export class InvalidPlanGenerationRequestError extends Error {
  override readonly name = 'InvalidPlanGenerationRequestError'

  constructor(cause?: z.ZodError) {
    super('Plan generation request does not satisfy the model port contract', { cause })
  }
}

export class InvalidPlanGenerationOutputError extends Error {
  override readonly name = 'InvalidPlanGenerationOutputError'

  constructor(cause?: unknown) {
    super('Model output does not satisfy the plan generation contract', { cause })
  }
}

export async function generatePlanCandidate(
  port: PlanGenerationPort,
  request: unknown,
  options?: PlanGenerationOptions,
): Promise<PlanGenerationOutput> {
  const parsedRequest = planGenerationRequestSchema.safeParse(request)

  if (!parsedRequest.success) {
    throw new InvalidPlanGenerationRequestError(parsedRequest.error)
  }

  const schema = planSchemaFor(parsedRequest.data.model)
  if (!schema) throw new InvalidPlanGenerationRequestError()
  const response = unwrapModelCallResponse(await port.generate(parsedRequest.data, options))
  options?.onUsage?.(response.usage)
  const parsedCandidate = schema.safeParse(response.candidate)

  if (!parsedCandidate.success) {
    throw new InvalidPlanGenerationOutputError(parsedCandidate.error)
  }
  if (
    parsedCandidate.data.stages.some((stage) => stage.tasks.some((task) => task.type !== 'COURSE'))
  )
    throw new InvalidPlanGenerationOutputError()

  return parsedCandidate.data
}
