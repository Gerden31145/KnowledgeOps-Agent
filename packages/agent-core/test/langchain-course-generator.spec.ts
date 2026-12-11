import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { describe, expect, it, vi } from 'vitest'

import { LangChainCourseGenerator } from '../src/index.js'
import {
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
    model: { ...validCourseGenerationRequest.model, promptVersion },
  }
}

describe('LangChainCourseGenerator prompt versions', () => {
  it('uses fenced-code instructions only for new v2 runs', async () => {
    const { factory, invoke } = createModelFactory()
    const generator = new LangChainCourseGenerator({ apiKey: 'fixture-key' }, factory)

    await generator.generate(requestWithPrompt('course-generation-v2'))
    await generator.generate(requestWithPrompt('course-generation-v1'))

    const v2Messages = invoke.mock.calls[0]![0] as { content: unknown }[]
    const v1Messages = invoke.mock.calls[1]![0] as { content: unknown }[]
    expect(String(v2Messages[0]!.content)).toContain('triple-backtick fenced code block')
    expect(String(v2Messages[0]!.content)).toContain('javascript, typescript, html, css, json')
    expect(String(v1Messages[0]!.content)).not.toContain('triple-backtick fenced code block')
  })

  it('keeps rejecting unknown prompt versions before invoking a model', async () => {
    const { factory, invoke } = createModelFactory()
    const generator = new LangChainCourseGenerator({ apiKey: 'fixture-key' }, factory)

    await expect(
      generator.generate(requestWithPrompt('course-generation-v3')),
    ).rejects.toMatchObject({ code: 'MODEL_CONFIGURATION_ERROR' })
    expect(invoke).not.toHaveBeenCalled()
  })
})
