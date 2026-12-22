import { toPublicExerciseSet } from '@knowledgeops/contracts'
import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { describe, expect, it, vi } from 'vitest'

import {
  generateCourseCandidate,
  LangChainCourseGenerator,
  type CourseGenerationRequest,
} from '../src/index.js'
import { continuousCourse, validCourseLearningPackage } from './fixtures/course-generation.js'
import {
  baselineMethod,
  continuousBaselineRequest,
  courseBaselineCases,
} from './fixtures/m11-course-baseline.js'

// 只模拟供应商回包，复用合成题库检查结构。题目内容不参与教学质量评测。
function syntheticPackage(point: string, followUpPoint = point) {
  const { sections, exercises } = validCourseLearningPackage
  return {
    sections,
    exercises: {
      multipleChoice: exercises.multipleChoice.map((question) => ({
        ...question,
        knowledgePointId: point,
      })),
      followUp: { ...exercises.followUp, knowledgePointIds: [followUpPoint] },
    },
  }
}

async function captureMessages(request: CourseGenerationRequest, parsed: unknown) {
  const invoke = vi
    .fn<(messages: { content: string }[]) => Promise<unknown>>()
    .mockResolvedValue({ parsed, raw: {} })
  const withStructuredOutput = vi.fn(() => ({ invoke }))
  const factory = vi.fn(() => ({ withStructuredOutput }) as unknown as BaseChatModel)
  const generator = new LangChainCourseGenerator(
    { apiKey: 'offline', structuredOutputMethod: baselineMethod },
    factory,
  )

  await expect(generateCourseCandidate(generator, request)).resolves.toEqual(parsed)
  expect(factory).toHaveBeenCalledWith(
    expect.objectContaining({ modelName: 'glm-5.3', reasoningEffort: 'low' }),
  )
  expect(withStructuredOutput).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ method: 'jsonMode' }),
  )
  expect(invoke).toHaveBeenCalledOnce()
  const [system, human] = invoke.mock.calls[0]![0]
  return { system: system!.content, human: human!.content }
}

describe('M11 B 组对照（离线）', () => {
  it.each(courseBaselineCases)(
    '$id 沿用 A 组学习条件，仅向 v5 提供限定的上下文，允许零提示',
    async (sample) => {
      const request = continuousBaselineRequest(sample)
      const { exercises } = syntheticPackage(sample.request.course.knowledgePoints[0].id)
      const { system, human } = await captureMessages(request, { ...continuousCourse, exercises })
      expect(system).toContain('Only context.previous describes published prerequisites')
      expect(system).not.toContain('Every section must combine')
      const sent = JSON.parse(human)
      expect(sent).toStrictEqual({
        ...sample.request,
        model: {
          ...sample.request.model,
          promptVersion: 'course-generation-v5',
          outputSchemaVersion: 'course-generation-output-v3',
        },
        context: request.context,
      })
      expect(human).not.toMatch(/preloadRoute|prefetch-v2|referenceAnswer|correctOptionId/)
      if (sample.id === 'search' || sample.id === 'switch') {
        const source = sample.history.previous[0]
        expect(sent.context.previous).toMatchObject([
          {
            sameScenario: sample.id === 'search',
            summary: { progress: source.summary },
            examples: [{ code: source.example }],
          },
        ])
      } else {
        expect(sent.context.previous).toEqual([])
      }
    },
  )
})

describe('M11 A 组复测（离线）', () => {
  it.each(courseBaselineCases)(
    '$id 只发送 v4 允许的输入，调用一次并按 v2 解析',
    async ({ request }) => {
      const parsed = syntheticPackage(request.course.knowledgePoints[0].id)
      const { system, human } = await captureMessages(request, parsed)
      expect(system).toContain('Every section must combine')
      expect(system).toContain('exercises.followUp.referenceAnswer')
      expect(JSON.parse(human)).toStrictEqual(request)
      expect(request.model).toMatchObject({
        promptVersion: 'course-generation-v4',
        outputSchemaVersion: 'course-generation-output-v2',
      })
      for (const item of request.review) {
        expect(request.course.knowledgePoints).toContainEqual(
          expect.objectContaining({ id: item.key, title: item.title }),
        )
      }
    },
  )

  it('保留旧版事件循环正文和代码，公开练习不带评分信息', async () => {
    const { request } = courseBaselineCases[2]
    const { sections, exercises } = await generateCourseCandidate(
      { generate: async () => validCourseLearningPackage },
      request,
    )
    expect(sections.map(({ id }) => id)).toEqual([
      'task-basics',
      'microtask-order',
      'rendering-boundary',
    ])
    expect(sections[1]).toMatchObject({
      title: '微任务的执行时机',
      explanation: '当前任务结束且调用栈清空后，浏览器会依次清空微任务队列，再进入后续调度。',
      scenario: 'Vue 批量更新希望把同一轮多次状态修改合并为一次 DOM 更新。',
      example:
        '```typescript\nconst update = Promise.resolve();\nvoid update.then(() => console.log("microtask"));\n```',
      misconception: '微任务并不是与 setTimeout 回调同属一个先进先出队列。',
    })
    const visible = toPublicExerciseSet(exercises)
    expect(visible.followUp).not.toHaveProperty('referenceAnswer')
    expect(visible.followUp).not.toHaveProperty('rubric')
    for (const question of visible.multipleChoice) {
      expect(question).not.toHaveProperty('correctOptionId')
      expect(question).not.toHaveProperty('explanation')
    }
  })

  it('旧版缺少易错点时明确报错，防止新契约静默改变基线', async () => {
    const { request } = courseBaselineCases[2]
    const sections = validCourseLearningPackage.sections.map((section) => ({
      ...section,
      misconception: undefined,
    }))
    const generate = async () => ({ ...validCourseLearningPackage, sections })
    await expect(generateCourseCandidate({ generate }, request)).rejects.toMatchObject({
      diagnostic: {
        failureType: 'SCHEMA_VALIDATION',
        schemaIssues: expect.arrayContaining([
          expect.objectContaining({ path: 'sections.0.misconception' }),
        ]),
      },
    })
  })

  it('合法 JSON 引用了平行分支的知识点也要拒绝', async () => {
    const { request } = courseBaselineCases[3]
    const candidate = syntheticPackage('promise-all', 'route-prefetch')
    await expect(
      generateCourseCandidate({ generate: async () => candidate }, request),
    ).rejects.toMatchObject({
      diagnostic: { failureType: 'KNOWLEDGE_REFERENCE' },
    })
  })
})
