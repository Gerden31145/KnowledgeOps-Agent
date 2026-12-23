import type { ModelPricing } from '@knowledgeops/contracts'
import { z } from 'zod'

const tokenCountSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)

export const modelUsageSchema = z
  .object({
    inputTokens: tokenCountSchema,
    outputTokens: tokenCountSchema,
    totalTokens: tokenCountSchema,
  })
  .strict()
  .refine((usage) => usage.totalTokens === usage.inputTokens + usage.outputTokens)

export type ModelUsage = z.infer<typeof modelUsageSchema>

// Each call rounds up once. A Run sums those estimates, not the unrounded token totals.
export function estimateModelCost(
  usage: Pick<ModelUsage, 'inputTokens' | 'outputTokens'>,
  pricing: ModelPricing,
): number | null {
  const numerator =
    BigInt(usage.inputTokens) * BigInt(pricing.inputMicrounitsPerMillionTokens) +
    BigInt(usage.outputTokens) * BigInt(pricing.outputMicrounitsPerMillionTokens)
  const cost = (numerator + 999_999n) / 1_000_000n
  return cost <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cost) : null
}

export interface ModelCallResponse<T> {
  candidate: T
  usage: ModelUsage | null
}

export function readLangChainModelUsage(raw: unknown): ModelUsage | null {
  const parsed = z
    .object({
      usage_metadata: z
        .object({
          input_tokens: tokenCountSchema,
          output_tokens: tokenCountSchema,
          total_tokens: tokenCountSchema,
        })
        .refine((usage) => usage.total_tokens === usage.input_tokens + usage.output_tokens),
    })
    .safeParse(raw)
  if (!parsed.success) return null
  return {
    inputTokens: parsed.data.usage_metadata.input_tokens,
    outputTokens: parsed.data.usage_metadata.output_tokens,
    totalTokens: parsed.data.usage_metadata.total_tokens,
  }
}

export function unwrapModelCallResponse(value: unknown): ModelCallResponse<unknown> {
  const parsed = z
    .object({ candidate: z.unknown(), usage: modelUsageSchema.nullable() })
    .safeParse(value)
  return parsed.success ? parsed.data : { candidate: value, usage: null }
}
