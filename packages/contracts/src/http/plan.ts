import { z } from 'zod'

import { markdownTargetPathSchema, planStatusSchema } from '../domain/plan.js'
import { planGenerationRunStateSchema } from '../domain/plan-generation-run-state.js'
import { taskStateSchema } from '../domain/task-state.js'
import { entityIdSchema, isoDateSchema, isoDateTimeSchema } from '../shared/primitives.js'

export const confirmPlanResponseSchema = z
  .object({
    planId: entityIdSchema,
    status: planStatusSchema.extract(['ACTIVE']),
    confirmedAt: isoDateTimeSchema,
    readyTaskIds: z.array(entityIdSchema),
  })
  .strict()

export const archivePlanResponseSchema = z
  .object({
    planId: entityIdSchema,
    status: planStatusSchema.extract(['ARCHIVED']),
  })
  .strict()

export const startTaskInputSchema = z
  .object({
    targetPath: markdownTargetPathSchema.optional(),
  })
  .strict()

export const startTaskResponseSchema = z
  .object({
    taskId: entityIdSchema,
    state: taskStateSchema.extract(['IN_PROGRESS']),
    version: z.number().int().nonnegative(),
    targetPath: markdownTargetPathSchema.nullable(),
  })
  .strict()

const planCollectionGoalSchema = z
  .object({
    id: entityIdSchema,
    title: z.string().trim().min(1).max(160),
    deadline: isoDateSchema,
    weeklyMinutes: z.number().int().positive(),
  })
  .strict()

export const planSummarySchema = z
  .object({
    id: entityIdSchema,
    version: z.number().int().positive(),
    status: planStatusSchema,
    confirmedAt: isoDateTimeSchema.nullable(),
    goal: planCollectionGoalSchema,
    completedTasks: z.number().int().nonnegative(),
    totalTasks: z.number().int().nonnegative(),
    currentTask: z
      .object({
        id: entityIdSchema,
        title: z.string().trim().min(1).max(160),
        state: taskStateSchema,
      })
      .strict()
      .nullable(),
  })
  .strict()

export const resumableGoalSchema = z
  .object({
    goal: planCollectionGoalSchema.extend({
      currentLevel: z.string().trim().min(1).max(500),
    }),
    run: z
      .object({
        id: entityIdSchema,
        status: planGenerationRunStateSchema,
        modelId: z.string().min(1).max(100),
      })
      .strict()
      .nullable(),
  })
  .strict()

export const planCollectionResponseSchema = z
  .object({
    plans: z.array(planSummarySchema),
    resumableGoals: z.array(resumableGoalSchema),
  })
  .strict()

export type ArchivePlanResponse = z.infer<typeof archivePlanResponseSchema>
export type ConfirmPlanResponse = z.infer<typeof confirmPlanResponseSchema>
export type StartTaskInput = z.infer<typeof startTaskInputSchema>
export type StartTaskResponse = z.infer<typeof startTaskResponseSchema>
export type PlanSummary = z.infer<typeof planSummarySchema>
export type ResumableGoal = z.infer<typeof resumableGoalSchema>
export type PlanCollectionResponse = z.infer<typeof planCollectionResponseSchema>
