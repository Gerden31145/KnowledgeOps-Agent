import { z } from 'zod'

import { modelCatalogIdSchema } from '../shared/primitives.js'

const microunitsSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)

export const modelPricingSchema = z
  .object({
    currency: z.enum(['CNY', 'USD']),
    inputMicrounitsPerMillionTokens: microunitsSchema,
    outputMicrounitsPerMillionTokens: microunitsSchema,
  })
  .strict()

export type ModelPricing = z.infer<typeof modelPricingSchema>

export const planGenerationModelSnapshotSchema = z
  .object({
    catalogId: modelCatalogIdSchema,
    provider: z.string().trim().min(1).max(64),
    modelName: z.string().trim().min(1).max(160),
    // 可选以兼容旧快照；未配置时保留供应商默认值，已冻结的 Run 不追加配置。
    reasoningEffort: z.enum(['low', 'high', 'max']).optional(),
    promptVersion: z.string().trim().min(1).max(64),
    outputSchemaVersion: z.string().trim().min(1).max(64),
    pricing: modelPricingSchema.optional(),
  })
  .strict()

export type PlanGenerationModelSnapshot = z.infer<typeof planGenerationModelSnapshotSchema>
