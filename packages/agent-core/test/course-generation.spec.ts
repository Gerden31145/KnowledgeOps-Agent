import { continuousCoursePackageSchema } from '@knowledgeops/contracts'
import { describe, expect, it } from 'vitest'

import {
  CONTINUOUS_COURSE_VERSIONS,
  InvalidCourseGenerationRequestError,
  InvalidCourseGenerationOutputError,
  courseContextSnapshotSchema,
  storedTeachingSummarySchema,
  generateCourseCandidate,
  type CourseGenerationPort,
} from '../src/index.js'
import {
  continuousCourse,
  legacyCourseLearningPackage,
  validCourseGenerationRequest,
  validCourseLearningPackage,
} from './fixtures/course-generation.js'

describe('course learning package generation', () => {
  const v5 = {
    ...validCourseGenerationRequest,
    model: { ...validCourseGenerationRequest.model, ...CONTINUOUS_COURSE_VERSIONS },
    context: {
      stage: '浏览器基础',
      nextTitles: [],
      previous: [],
      scenario: null,
      teachingPlan: null,
    },
  }
  it('requires a complete version pair and a validated snapshot before calling the provider', async () => {
    const port = {
      generate: async () => {
        throw new Error('unexpected invocation')
      },
    }
    for (const request of [
      { ...v5, context: undefined },
      { ...v5, model: { ...v5.model, outputSchemaVersion: 'course-generation-output-v2' } },
      { ...v5, model: validCourseGenerationRequest.model },
    ])
      await expect(generateCourseCandidate(port, request)).rejects.toBeInstanceOf(
        InvalidCourseGenerationRequestError,
      )
  })

  it.each([
    'inline code',
    'adjacent blocks',
    'fenced answer',
    'summary',
    'follow-up prompt',
    'choice prompt',
    'option',
  ])('rejects a visible copy of the reference answer in %s', async (location) => {
    const candidate = continuousCoursePackageSchema.parse(continuousCourse)
    const { followUp, multipleChoice } = candidate.exercises
    const answer = followUp.referenceAnswer
    const formatted = answer.replaceAll('nextTick', '`nextTick`')
    const blocks = candidate.sections[0]!.blocks
    switch (location) {
      case 'inline code':
        blocks.push({ type: 'text', text: formatted })
        break
      case 'adjacent blocks':
        blocks.push(
          { type: 'text', text: answer.slice(0, 9) },
          { type: 'text', text: answer.slice(9) },
        )
        break
      case 'fenced answer':
        followUp.referenceAnswer = '```js\nconsole.log(`result: ${value}`)\n```'
        blocks.push({
          type: 'code',
          id: 'result',
          language: 'javascript',
          code: 'console.log(`result: ${value}`)',
        })
        break
      case 'summary':
        candidate.teachingSummary.progress = formatted
        break
      case 'follow-up prompt':
        followUp.prompt += answer
        break
      case 'choice prompt':
        multipleChoice[0]!.prompt += answer
        break
      case 'option':
        multipleChoice[0]!.options[0]!.text = answer
    }
    await expect(
      generateCourseCandidate({ generate: async () => candidate }, v5),
    ).rejects.toMatchObject({
      diagnostic: {
        failureType: 'SCHEMA_VALIDATION',
        schemaIssues: [{ path: 'exercises.followUp.referenceAnswer' }],
      },
    })
  })

  it('also protects the default v4 output while allowing a partial teaching example', async () => {
    const candidate = structuredClone(validCourseLearningPackage)
    const { followUp, multipleChoice } = candidate.exercises
    const port = { generate: async () => candidate }
    multipleChoice[0]!.prompt += followUp.referenceAnswer.slice(0, 20)
    await expect(generateCourseCandidate(port, validCourseGenerationRequest)).resolves.toEqual(
      candidate,
    )
    multipleChoice[0]!.prompt += followUp.referenceAnswer.slice(20)
    await expect(
      generateCourseCandidate(port, validCourseGenerationRequest),
    ).rejects.toBeInstanceOf(InvalidCourseGenerationOutputError)
  })

  it('allows an optional hint without any code example', async () => {
    const candidate = {
      ...continuousCourse,
      sections: continuousCourse.sections.map((section, i) => ({
        ...section,
        blocks: [
          section.blocks[0],
          ...(i === 0 ? [{ type: 'hint', text: '注意当前调用栈。' }] : []),
        ],
      })),
      teachingSummary: {
        ...continuousCourse.teachingSummary,
        exampleBlockIds: [],
        openProblem: null,
      },
    }
    await expect(generateCourseCandidate({ generate: async () => candidate }, v5)).resolves.toEqual(
      candidate,
    )
  })

  it('v5 allows three ordered references but rejects four even if all four blocks exist', async () => {
    const candidate = structuredClone(continuousCourse)
    for (const id of ['first', 'second', 'third'])
      candidate.sections[0]!.blocks.push({
        type: 'code',
        language: 'javascript',
        id,
        code: 'run()',
      })
    candidate.teachingSummary.exampleBlockIds = ['third', 'promise', 'first']
    const port = { generate: async () => candidate }
    await expect(generateCourseCandidate(port, v5)).resolves.toEqual(candidate)
    candidate.teachingSummary.exampleBlockIds.push('second')
    await expect(generateCourseCandidate(port, v5)).rejects.toBeInstanceOf(
      InvalidCourseGenerationOutputError,
    )
  })

  const source = { courseVersionId: v5.course.taskId, title: '前置课程', sameScenario: true }
  const snippet = (id: string, length: number) => ({
    type: 'code',
    language: 'javascript',
    id,
    code: 'x'.repeat(length),
  })
  const snapshot = (previous: unknown[]) => ({
    goal: v5.goal,
    course: v5.course,
    context: { ...v5.context, previous },
  })
  it('normalizes old records only on read, including nullable single-example snapshots', async () => {
    const { concepts, progress, openProblem } = continuousCourse.teachingSummary
    const summary = { concepts, progress, openProblem, exampleBlockId: 'promise' }
    expect(storedTeachingSummarySchema.parse(summary)).toEqual(continuousCourse.teachingSummary)
    for (const example of [snippet('promise', 12), null]) {
      const record = { ...summary, exampleBlockId: example?.id ?? null }
      const parsed = courseContextSnapshotSchema.parse(
        snapshot([{ ...source, summary: record, example }]),
      )
      expect(parsed.context.previous[0]).toMatchObject({
        summary: { exampleBlockIds: example ? ['promise'] : [] },
        examples: example ? [example] : [],
      })
    }
    await expect(
      generateCourseCandidate(
        { generate: async () => ({ ...continuousCourse, teachingSummary: summary }) },
        v5,
      ),
    ).rejects.toBeInstanceOf(InvalidCourseGenerationOutputError)
  })

  it('rejects duplicate, unreferenced or over-budget frozen examples across lessons', () => {
    const summary = { ...continuousCourse.teachingSummary, exampleBlockIds: ['a', 'b'] }
    const first = { ...source, summary, examples: [snippet('a', 1200), snippet('b', 1200)] }
    const second = {
      ...source,
      courseVersionId: v5.generationRunId,
      summary,
      examples: [snippet('a', 1)],
    }
    expect(courseContextSnapshotSchema.safeParse(snapshot([first])).success).toBe(true)
    for (const previous of [
      [first, second],
      [{ ...first, examples: [snippet('a', 1201)] }],
      [{ ...first, examples: [snippet('a', 1), snippet('a', 1)] }],
      [{ ...first, examples: [snippet('c', 1)] }],
    ])
      expect(courseContextSnapshotSchema.safeParse(snapshot(previous)).success).toBe(false)
  })

  it('rejects invalid IDs, copied answers and incomplete flexible packages', async () => {
    const { sections, teachingSummary, exercises } = continuousCourse
    for (const candidate of [
      validCourseLearningPackage,
      { sections, exercises },
      {
        ...continuousCourse,
        teachingSummary: { ...teachingSummary, exampleBlockIds: ['promise', 'missing'] },
      },
      {
        ...continuousCourse,
        teachingSummary: { ...teachingSummary, exampleBlockIds: ['promise', 'promise'] },
      },
      {
        ...continuousCourse,
        teachingSummary: { ...teachingSummary, progress: exercises.followUp.referenceAnswer },
      },
      { ...continuousCourse, sections: [...sections, sections[0]] },
      { ...continuousCourse, sections: [...sections, { ...sections[1], id: 'other' }] },
      {
        ...continuousCourse,
        sections: [
          ...sections,
          { id: 'other', title: '提示', blocks: [{ type: 'hint', text: '注意' }] },
        ],
      },
      {
        ...continuousCourse,
        exercises: { ...exercises, followUp: { ...exercises.followUp, id: 'choice-one' } },
      },
      {
        ...continuousCourse,
        exercises: {
          ...exercises,
          followUp: { ...exercises.followUp, knowledgePointIds: ['outside'] },
        },
      },
    ])
      await expect(
        generateCourseCandidate({ generate: async () => candidate }, v5),
      ).rejects.toBeInstanceOf(InvalidCourseGenerationOutputError)
  })
  it('generates course sections and the complete exercise set through one boundary', async () => {
    const port: CourseGenerationPort = { generate: async () => validCourseLearningPackage }
    await expect(generateCourseCandidate(port, validCourseGenerationRequest)).resolves.toEqual(
      validCourseLearningPackage,
    )
  })

  it('rejects exercises that reference knowledge outside the course outline', async () => {
    const invalid = structuredClone(validCourseLearningPackage)
    invalid.exercises.multipleChoice[0]!.knowledgePointId = 'unknown-point'
    await expect(
      generateCourseCandidate({ generate: async () => invalid }, validCourseGenerationRequest),
    ).rejects.toBeInstanceOf(InvalidCourseGenerationOutputError)
  })

  it('requires a usable reference answer only for new exercise sets', async () => {
    const legacy = { generate: async () => legacyCourseLearningPackage }
    await expect(
      generateCourseCandidate(legacy, validCourseGenerationRequest),
    ).rejects.toBeInstanceOf(InvalidCourseGenerationOutputError)
    const blank = structuredClone(validCourseLearningPackage)
    await expect(
      generateCourseCandidate(
        {
          generate: async () => ({
            ...blank,
            exercises: {
              ...blank.exercises,
              followUp: { ...blank.exercises.followUp, referenceAnswer: '   ' },
            },
          }),
        },
        validCourseGenerationRequest,
      ),
    ).rejects.toBeInstanceOf(InvalidCourseGenerationOutputError)
    await expect(
      generateCourseCandidate(legacy, {
        ...validCourseGenerationRequest,
        model: {
          ...validCourseGenerationRequest.model,
          promptVersion: 'course-generation-v2',
          outputSchemaVersion: 'course-generation-output-v1',
        },
      }),
    ).resolves.toEqual(legacyCourseLearningPackage)
  })

  it('rejects an invalid correct option or an incomplete exercise set', async () => {
    const wrongOption = structuredClone(validCourseLearningPackage)
    wrongOption.exercises.multipleChoice[0]!.correctOptionId = 'missing'
    const incomplete = structuredClone(validCourseLearningPackage)
    incomplete.exercises.multipleChoice.pop()
    const port: CourseGenerationPort = {
      generate: async () => wrongOption,
    }
    await expect(
      generateCourseCandidate(port, validCourseGenerationRequest),
    ).rejects.toBeInstanceOf(InvalidCourseGenerationOutputError)
    await expect(
      generateCourseCandidate({ generate: async () => incomplete }, validCourseGenerationRequest),
    ).rejects.toBeInstanceOf(InvalidCourseGenerationOutputError)
  })
})
