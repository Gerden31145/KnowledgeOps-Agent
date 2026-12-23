import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { describe, expect, it, vi } from 'vitest'

import {
  CONTINUOUS_COURSE_VERSIONS,
  LangChainCourseGenerator,
  generateCourseCandidate,
} from '../src/index.js'
import {
  continuousCourse,
  legacyCourseLearningPackage,
  validCourseGenerationRequest,
  validCourseLearningPackage,
} from './fixtures/course-generation.js'

function createModelFactory() {
  const invoke = vi.fn().mockResolvedValue({ parsed: validCourseLearningPackage, raw: {} })
  const factory = vi.fn(
    () => ({ withStructuredOutput: () => ({ invoke }) }) as unknown as BaseChatModel,
  )
  return { factory, invoke }
}

function requestWithPrompt(promptVersion: string) {
  return {
    ...validCourseGenerationRequest,
    model: {
      ...validCourseGenerationRequest.model,
      promptVersion,
      outputSchemaVersion: 'course-generation-output-v1',
    },
  }
}

describe('course output diagnostics', () => {
  it.each([
    ['stop', 'SCHEMA_VALIDATION', JSON.stringify(legacyCourseLearningPackage)],
    ['stop', 'JSON_PARSE', '{"private-answer":'],
    ['length', 'TRUNCATED', undefined],
    ['private-reason', 'PARSER_REJECTED', JSON.stringify(validCourseLearningPackage)],
  ])('classifies %s responses as %s without retrying', async (reason, failureType, content) => {
    const { factory, invoke } = createModelFactory()
    invoke.mockResolvedValue({
      parsed: null,
      raw: {
        content,
        response_metadata: { finish_reason: reason },
        usage_metadata: { input_tokens: 10, output_tokens: 20, total_tokens: 30 },
      },
    })
    const generator = new LangChainCourseGenerator(
      { apiKey: 'fixture-key', structuredOutputMethod: 'jsonMode' },
      factory,
    )
    const result = generator.generate(validCourseGenerationRequest)
    await expect(result).rejects.toMatchObject({
      code: 'MODEL_OUTPUT_INVALID',
      usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
      diagnostic: {
        failureType,
        finishReason: reason === 'private-reason' ? 'unknown' : reason,
        ...(failureType === 'SCHEMA_VALIDATION'
          ? {
              schemaIssues: [{ path: 'exercises.followUp.referenceAnswer', code: 'invalid_type' }],
            }
          : {}),
      },
    })
    expect(invoke).toHaveBeenCalledOnce()
  })

  it('keeps bounded issue codes and schema paths without unknown keys or content', async () => {
    const { factory, invoke } = createModelFactory()
    invoke.mockResolvedValue({
      parsed: { sections: Array(8).fill({ 'private-key': 'private-content' }) },
      raw: { content: 'private-content', response_metadata: { finish_reason: 'private-reason' } },
    })
    const generator = new LangChainCourseGenerator({ apiKey: 'fixture-key' }, factory)
    const error = await generator.generate(validCourseGenerationRequest).catch((e) => e)
    expect(error.diagnostic.failureType).toBe('SCHEMA_VALIDATION')
    expect(error.diagnostic.schemaIssues).toHaveLength(5)
    expect(JSON.stringify(error.diagnostic)).not.toContain('private')
  })

  it('classifies a syntax error thrown before the SDK returns any metadata', async () => {
    const { factory, invoke } = createModelFactory()
    invoke.mockRejectedValueOnce(new SyntaxError('private content'))
    const generator = new LangChainCourseGenerator({ apiKey: 'fixture-key' }, factory)
    await expect(generator.generate(validCourseGenerationRequest)).rejects.toMatchObject({
      code: 'MODEL_OUTPUT_INVALID',
      usage: null,
      diagnostic: { failureType: 'JSON_PARSE' },
    })
  })
})

describe('LangChainCourseGenerator prompt versions', () => {
  it('passes the remaining output allowance to the SDK factory', async () => {
    const { factory } = createModelFactory()
    const generator = new LangChainCourseGenerator({ apiKey: 'fixture-key' }, factory)
    await generateCourseCandidate(generator, validCourseGenerationRequest, {
      maxOutputTokens: 1234,
    })
    expect(factory).toHaveBeenCalledWith(expect.objectContaining({ maxOutputTokens: 1234 }))
  })

  it.each(['jsonMode', 'jsonSchema'] as const)(
    'v5 sends frozen context and accepts zero hints in one %s call',
    async (method) => {
      const { factory, invoke } = createModelFactory()
      invoke.mockResolvedValue({ parsed: continuousCourse, raw: {} })
      const request = {
        ...validCourseGenerationRequest,
        model: { ...validCourseGenerationRequest.model, ...CONTINUOUS_COURSE_VERSIONS },
        context: {
          stage: '浏览器基础',
          nextTitles: ['浏览器渲染'],
          previous: [],
          scenario: null,
          teachingPlan: null,
        },
      }
      const generator = new LangChainCourseGenerator(
        { apiKey: 'fixture-key', structuredOutputMethod: method },
        factory,
      )
      await expect(generateCourseCandidate(generator, request)).resolves.toEqual(continuousCourse)
      expect(invoke).toHaveBeenCalledOnce()
      const [system, human] = invoke.mock.calls[0]![0] as { content: string }[]
      expect(system!.content).not.toContain('Every section must combine')
      expect(system!.content).toContain('never invent previous code')
      expect(system!.content).toContain('exampleBlockIds to up to 3 distinct code block IDs')
      expect(JSON.parse(human!.content)).toEqual(request)
    },
  )
  it('requires a model answer in the current prompt and JSON schema', async () => {
    const { factory, invoke } = createModelFactory()
    const generator = new LangChainCourseGenerator(
      { apiKey: 'fixture-key', structuredOutputMethod: 'jsonMode' },
      factory,
    )
    await generator.generate(validCourseGenerationRequest)
    const messages = invoke.mock.calls[0]![0] as { content: string }[]
    const system = messages[0]!.content
    expect(system).toContain('exercises.followUp.referenceAnswer')
    expect(system).toContain('triple-backtick fenced code block')
    expect(system).toContain('java, go, rust, python, or sql')
    expect(system).toContain('jsx or tsx for React components and vue')
    const schema = JSON.parse(system.split('Return JSON matching this JSON Schema exactly:\n')[1]!)
    expect(schema.properties.exercises.properties.followUp.required).toContain('referenceAnswer')
  })

  it('keeps the original language list for queued v3 runs with reference answers', async () => {
    const { factory, invoke } = createModelFactory()
    const generator = new LangChainCourseGenerator({ apiKey: 'fixture-key' }, factory)
    await generator.generate({
      ...validCourseGenerationRequest,
      model: { ...validCourseGenerationRequest.model, promptVersion: 'course-generation-v3' },
    })
    const messages = invoke.mock.calls[0]![0] as { content: string }[]
    expect(messages[0]!.content).toContain('json, shell, or markdown.')
    expect(messages[0]!.content).toContain('exercises.followUp.referenceAnswer')
    expect(messages[0]!.content).not.toContain('jsx')
  })

  it('preserves the prompts and answer-free output shape of queued v1 and v2 runs', async () => {
    const { factory, invoke } = createModelFactory()
    invoke.mockResolvedValue({ parsed: legacyCourseLearningPackage, raw: {} })
    const generator = new LangChainCourseGenerator({ apiKey: 'fixture-key' }, factory)

    await generator.generate(requestWithPrompt('course-generation-v2'))
    await generator.generate(requestWithPrompt('course-generation-v1'))

    const v2Messages = invoke.mock.calls[0]![0] as { content: unknown }[]
    const v1Messages = invoke.mock.calls[1]![0] as { content: unknown }[]
    expect(String(v2Messages[0]!.content)).toContain('triple-backtick fenced code block')
    expect(String(v2Messages[0]!.content)).toContain('javascript, typescript, html, css, json')
    expect(String(v1Messages[0]!.content)).not.toContain('triple-backtick fenced code block')
    expect(String(v2Messages[0]!.content)).not.toContain('referenceAnswer')
  })

  it('rejects unknown prompts and mismatched schemas before invoking a model', async () => {
    const { factory, invoke } = createModelFactory()
    const generator = new LangChainCourseGenerator({ apiKey: 'fixture-key' }, factory)

    for (const version of ['course-generation-v3', 'course-generation-v4', 'unknown']) {
      await expect(generator.generate(requestWithPrompt(version))).rejects.toMatchObject({
        code: 'MODEL_CONFIGURATION_ERROR',
      })
    }
    expect(invoke).not.toHaveBeenCalled()
  })
})
