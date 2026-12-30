import type { ModelPricing } from '@knowledgeops/contracts'
import { z } from 'zod'

import { estimateModelCost } from '../models/model-usage.js'

const positive = z.number().int().positive()
export const courseBudgetSchema = z
  .strictObject({
    maxCalls: z.union([z.literal(1), z.literal(2), z.literal(4)]),
    maxTotalTokens: positive,
    maxOutputTokens: positive.max(16_384),
    maxCostMicrounits: z.number().int().nonnegative().nullable(),
    reviewReserve: z
      .strictObject({
        tokens: positive,
        costMicrounits: z.number().int().nonnegative(),
        timeMs: positive,
      })
      .nullable(),
  })
  .refine(({ maxCalls, maxCostMicrounits, reviewReserve }) =>
    maxCalls === 1
      ? reviewReserve === null
      : reviewReserve !== null &&
        maxCostMicrounits !== null &&
        (reviewReserve.costMicrounits > 0 || maxCostMicrounits === 0),
  )

export type CourseBudget = z.infer<typeof courseBudgetSchema>

// The M11 output allowance plus equal input headroom
// defines an estimated spend limit in the frozen model's own currency.
export function singleCourseBudget(pricing?: ModelPricing): CourseBudget {
  const maxOutputTokens = 16_384
  return {
    maxCalls: 1,
    maxTotalTokens: maxOutputTokens * 2,
    maxOutputTokens,
    maxCostMicrounits: pricing
      ? estimateModelCost({ inputTokens: maxOutputTokens, outputTokens: maxOutputTokens }, pricing)
      : null,
    reviewReserve: null,
  }
}

// Two full generation allowances shared across up to four calls. Keep half
// of one allowance available for the next mandatory review, even on repair.
export function reviewedCourseBudget(pricing: ModelPricing, timeoutMs: number): CourseBudget {
  const single = singleCourseBudget(pricing)
  return courseBudgetSchema.parse({
    ...single,
    maxCalls: 4,
    maxTotalTokens: single.maxTotalTokens * 2,
    maxCostMicrounits: single.maxCostMicrounits === null ? null : single.maxCostMicrounits * 2,
    reviewReserve: {
      tokens: single.maxTotalTokens / 2,
      costMicrounits: Math.ceil((single.maxCostMicrounits ?? 0) / 2),
      timeMs: Math.ceil(timeoutMs / 4),
    },
  })
}
