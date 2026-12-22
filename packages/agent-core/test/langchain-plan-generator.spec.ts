import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { ChatOpenAI } from '@langchain/openai'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  LangChainPlanGenerator,
  SCENARIO_PLAN_VERSIONS,
  PlanGenerationModelError,
  generatePlanCandidate,
  type LangChainChatModelFactory,
} from '../src/index.js'
import {
  scenarioPlan,
  validPlanGenerationOutput,
  validPlanGenerationRequest,
} from './fixtures/plan-generation.js'

function createModelFactory(result: unknown) {
  const invoke = vi.fn().mockResolvedValue(result)
  const withStructuredOutput = vi.fn().mockReturnValue({ invoke })
  const factory = vi.fn(() => ({ withStructuredOutput }) as unknown as BaseChatModel)

  return { factory, invoke, withStructuredOutput }
}

afterEach(() => vi.unstubAllGlobals())

describe('LangChainPlanGenerator', () => {
  it.each(['jsonMode', 'jsonSchema'] as const)(
    'plans scenarios in a single SDK call using %s',
    async (structuredOutputMethod) => {
      const candidate = scenarioPlan('switch')
      const fetchResponse = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            id: 'chatcmpl-scenario',
            object: 'chat.completion',
            model: 'test-model',
            choices: [
              {
                index: 0,
                finish_reason: 'stop',
                message: { role: 'assistant', content: JSON.stringify(candidate) },
              },
            ],
          }),
          { headers: { 'Content-Type': 'application/json' } },
        ),
      )
      vi.stubGlobal('fetch', fetchResponse)
      const generator = new LangChainPlanGenerator({
        apiKey: 'fake',
        baseUrl: 'https://provider.example/v1',
        structuredOutputMethod,
      })
      await expect(
        generatePlanCandidate(generator, {
          ...validPlanGenerationRequest,
          model: { ...validPlanGenerationRequest.model, ...SCENARIO_PLAN_VERSIONS },
        }),
      ).resolves.toEqual(candidate)
      expect(fetchResponse).toHaveBeenCalledOnce()
      const body = JSON.parse(fetchResponse.mock.calls[0]![1].body)
      expect(body.messages[0].content).toContain('Only dependsOnTaskIds')
      const schema =
        structuredOutputMethod === 'jsonMode'
          ? body.messages[0].content
          : JSON.stringify(body.response_format.json_schema.schema)
      expect(schema).toContain('"scenarioId"')
      expect(schema).not.toContain('MARKDOWN_NOTE')
    },
  )
  it.each([undefined, 'low'] as const)(
    'sends JSON-mode schema and frozen reasoning effort %s through the real SDK',
    async (reasoningEffort) => {
      const fetchResponse = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            id: 'chatcmpl-test',
            object: 'chat.completion',
            created: 0,
            model: 'glm-5.3',
            choices: [
              {
                index: 0,
                finish_reason: 'stop',
                message: {
                  role: 'assistant',
                  content: JSON.stringify(validPlanGenerationOutput),
                },
              },
            ],
          }),
          { headers: { 'Content-Type': 'application/json' } },
        ),
      )
      vi.stubGlobal('fetch', fetchResponse)
      const generator = new LangChainPlanGenerator({
        apiKey: 'server-secret',
        baseUrl: 'https://provider.example/v4',
        structuredOutputMethod: 'jsonMode',
      })

      await expect(
        generatePlanCandidate(generator, {
          ...validPlanGenerationRequest,
          model: {
            ...validPlanGenerationRequest.model,
            ...(reasoningEffort ? { reasoningEffort } : {}),
          },
        }),
      ).resolves.toEqual(validPlanGenerationOutput)
      expect(fetchResponse).toHaveBeenCalledOnce()
      const [url, init] = fetchResponse.mock.calls[0]!
      expect(String(url)).toBe('https://provider.example/v4/chat/completions')
      const body = JSON.parse(init.body)
      expect(body.response_format).toEqual({ type: 'json_object' })
      expect(body.reasoning_effort).toBe(reasoningEffort)
      if (!reasoningEffort) expect(body).not.toHaveProperty('reasoning_effort')
      expect(body.messages[0].content).toContain('acceptanceCriteria')
      expect(body.messages[0].content).toContain('dependsOnTaskIds')
      expect(body.messages[0].content).toContain('minCharacters')
      expect(body.messages[0].content).toContain('heading')
      expect(JSON.stringify(body)).not.toContain('server-secret')
    },
  )

  it.each(['jsonSchema', 'jsonMode'] as const)(
    'rejects wrong-shaped content in %s mode without misclassifying SDK validation',
    async (method) => {
      const fetchResponse = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            id: 'chatcmpl-test',
            object: 'chat.completion',
            created: 0,
            model: 'glm-5.3',
            choices: [
              {
                index: 0,
                finish_reason: 'stop',
                message: { role: 'assistant', content: '{"stages":[{}]}' },
              },
            ],
          }),
          { headers: { 'Content-Type': 'application/json' } },
        ),
      )
      const generator = new LangChainPlanGenerator(
        { apiKey: 'server-secret', structuredOutputMethod: method },
        (input) =>
          new ChatOpenAI({
            apiKey: input.apiKey,
            model: input.modelName,
            maxRetries: 0,
            configuration: { fetch: fetchResponse },
          }),
      )

      await expect(generator.generate(validPlanGenerationRequest)).rejects.toMatchObject({
        code: 'MODEL_OUTPUT_INVALID',
      })
      expect(fetchResponse).toHaveBeenCalledOnce()
    },
  )

  it('uses LangChain structured output without leaking its types through the business port', async () => {
    const { factory, invoke, withStructuredOutput } = createModelFactory({
      raw: { usage_metadata: { input_tokens: 13, output_tokens: 17, total_tokens: 30 } },
      parsed: validPlanGenerationOutput,
    })
    const generator = new LangChainPlanGenerator({ apiKey: 'server-secret' }, factory)
    const onUsage = vi.fn()

    await expect(
      generatePlanCandidate(generator, validPlanGenerationRequest, { onUsage }),
    ).resolves.toEqual(validPlanGenerationOutput)
    expect(onUsage).toHaveBeenCalledWith({ inputTokens: 13, outputTokens: 17, totalTokens: 30 })

    expect(factory).toHaveBeenCalledWith({
      apiKey: 'server-secret',
      modelName: 'test-model',
    })
    expect(withStructuredOutput).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        includeRaw: true,
        name: 'knowledgeops_plan_generation',
        strict: true,
      }),
    )
    expect(invoke).toHaveBeenCalledOnce()
    expect(JSON.stringify(invoke.mock.calls[0]?.[0])).not.toContain('server-secret')
  })

  it('maps an unparseable structured response to an explicit output error', async () => {
    const { factory } = createModelFactory({ raw: {}, parsed: null })
    const generator = new LangChainPlanGenerator({ apiKey: 'server-secret' }, factory)

    await expect(generator.generate(validPlanGenerationRequest)).rejects.toMatchObject({
      code: 'MODEL_OUTPUT_INVALID',
      constructor: PlanGenerationModelError,
    })
  })

  it('rejects missing credentials, unsupported providers, and unknown contract versions', async () => {
    const neverCalled: LangChainChatModelFactory = vi.fn()

    await expect(
      new LangChainPlanGenerator({}, neverCalled).generate(validPlanGenerationRequest),
    ).rejects.toMatchObject({ code: 'MODEL_CONFIGURATION_ERROR' })

    await expect(
      new LangChainPlanGenerator({ apiKey: 'server-secret' }, neverCalled).generate({
        ...validPlanGenerationRequest,
        model: { ...validPlanGenerationRequest.model, provider: 'unsupported' },
      }),
    ).rejects.toMatchObject({ code: 'MODEL_CONFIGURATION_ERROR' })

    await expect(
      new LangChainPlanGenerator({ apiKey: 'server-secret' }, neverCalled).generate({
        ...validPlanGenerationRequest,
        model: { ...validPlanGenerationRequest.model, promptVersion: 'unknown-prompt' },
      }),
    ).rejects.toMatchObject({ code: 'MODEL_CONFIGURATION_ERROR' })

    expect(neverCalled).not.toHaveBeenCalled()
  })

  it('does not silently upgrade a run with a frozen v1 model snapshot', async () => {
    const factory: LangChainChatModelFactory = vi.fn()
    await expect(
      new LangChainPlanGenerator({ apiKey: 'fixture-secret' }, factory).generate({
        ...validPlanGenerationRequest,
        model: {
          ...validPlanGenerationRequest.model,
          promptVersion: 'plan-generation-v1',
          outputSchemaVersion: 'plan-generation-output-v1',
        },
      }),
    ).rejects.toMatchObject({ code: 'MODEL_CONFIGURATION_ERROR' })
    expect(factory).not.toHaveBeenCalled()
  })

  it('distinguishes an aborted invocation from an upstream failure', async () => {
    const upstreamError = new Error('provider unavailable')
    const invoke = vi.fn().mockRejectedValue(upstreamError)
    const factory = vi.fn(
      () => ({ withStructuredOutput: () => ({ invoke }) }) as unknown as BaseChatModel,
    )
    const generator = new LangChainPlanGenerator({ apiKey: 'server-secret' }, factory)

    await expect(generator.generate(validPlanGenerationRequest)).rejects.toMatchObject({
      code: 'MODEL_UPSTREAM_ERROR',
      cause: upstreamError,
    })

    const controller = new AbortController()
    controller.abort()

    await expect(
      generator.generate(validPlanGenerationRequest, { signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'MODEL_ABORTED' })
  })
})
