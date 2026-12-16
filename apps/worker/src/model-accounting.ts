import { modelUsageSchema, type ModelUsage } from '@knowledgeops/agent-core'
import { modelPricingSchema, type ModelPricing } from '@knowledgeops/contracts'
import { z } from 'zod'

const integerSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)

export const modelAccountingSchema = z
  .object({
    usage: modelUsageSchema.nullable(),
    pricing: modelPricingSchema.nullable(),
    costMicrounits: integerSchema.nullable(),
    usageComplete: z.boolean(),
    warnings: z.array(
      z.enum(['MODEL_USAGE_UNKNOWN', 'MODEL_PRICING_UNKNOWN', 'MODEL_ACCOUNTING_INVALID']),
    ),
  })
  .strict()

export type ModelAccounting = z.infer<typeof modelAccountingSchema>

export function buildModelAccounting(
  usage: ModelUsage | null,
  pricing: ModelPricing | null,
): ModelAccounting {
  const warnings: ModelAccounting['warnings'] = []
  if (!usage) warnings.push('MODEL_USAGE_UNKNOWN')
  if (!pricing) warnings.push('MODEL_PRICING_UNKNOWN')
  const costMicrounits = usage && pricing ? costOf(usage, pricing) : null
  if (usage && pricing && costMicrounits === null) warnings.push('MODEL_ACCOUNTING_INVALID')
  return {
    usage,
    pricing,
    costMicrounits,
    usageComplete: Boolean(usage && pricing && costMicrounits !== null),
    warnings,
  }
}

export function readModelPricing(value: unknown): ModelPricing | null {
  const parsed = modelPricingSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

export function readModelUsageFromError(error: unknown): ModelUsage | null {
  if (typeof error !== 'object' || error === null || !('usage' in error)) return null
  const parsed = modelUsageSchema.safeParse(error.usage)
  return parsed.success ? parsed.data : null
}

function costOf(usage: ModelUsage, pricing: ModelPricing): number | null {
  const numerator =
    BigInt(usage.inputTokens) * BigInt(pricing.inputMicrounitsPerMillionTokens) +
    BigInt(usage.outputTokens) * BigInt(pricing.outputMicrounitsPerMillionTokens)
  const cost = (numerator + 999_999n) / 1_000_000n
  return cost <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cost) : null
}
