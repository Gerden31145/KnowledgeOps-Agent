import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { describe, expect, it, vi } from 'vitest'

import { LangChainCourseGenerator } from '../src/index.js'
import {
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

describe('LangChainCourseGenerator prompt versions', () => {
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
