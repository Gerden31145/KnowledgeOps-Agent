import { describe, expect, it } from 'vitest'

import { buildModelAccounting } from '../src/model-accounting.js'

const pricing = {
  currency: 'CNY' as const,
  inputMicrounitsPerMillionTokens: 1_000_000,
  outputMicrounitsPerMillionTokens: 2_000_000,
}

describe('model accounting', () => {
  it('uses the frozen price and preserves exact token counts', () => {
    expect(
      buildModelAccounting({ inputTokens: 1_000, outputTokens: 500, totalTokens: 1_500 }, pricing),
    ).toEqual({
      usage: { inputTokens: 1_000, outputTokens: 500, totalTokens: 1_500 },
      pricing,
      costMicrounits: 2_000,
      usageComplete: true,
      warnings: [],
    })
  })

  it('does not turn missing usage into zero tokens or zero cost', () => {
    expect(buildModelAccounting(null, pricing)).toMatchObject({
      usage: null,
      costMicrounits: null,
      usageComplete: false,
      warnings: ['MODEL_USAGE_UNKNOWN'],
    })
  })

  it('keeps known tokens while marking a missing price as incomplete', () => {
    const usage = { inputTokens: 10, outputTokens: 20, totalTokens: 30 }
    expect(buildModelAccounting(usage, null)).toMatchObject({
      usage,
      pricing: null,
      costMicrounits: null,
      usageComplete: false,
      warnings: ['MODEL_PRICING_UNKNOWN'],
    })
  })
})
