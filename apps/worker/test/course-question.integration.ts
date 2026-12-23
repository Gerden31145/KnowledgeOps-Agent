import {
  buildCourseExerciseReport,
  CONTINUOUS_COURSE_VERSIONS,
  CourseQuestionModelError,
  type CourseQuestionRequest,
} from '@knowledgeops/agent-core'
import { createDatabaseClient } from '@knowledgeops/database'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import {
  continuousCourse,
  legacyCourseLearningPackage,
  validCourseLearningPackage,
} from '../../../packages/agent-core/test/fixtures/course-generation.js'
import { CourseQuestionService } from '../../api/src/courses/course-question.service.js'
import { CourseExerciseService } from '../../api/src/courses/course-exercise.service.js'
import { CourseExerciseExecutionRepository } from '../src/course-exercise/course-exercise-execution.repository.js'
import { CourseExerciseJobProcessor } from '../src/course-exercise/course-exercise-job-processor.js'
import { CourseQuestionExecutionRepository } from '../src/course-question/course-question-execution.repository.js'
import { CourseQuestionJobProcessor } from '../src/course-question/course-question-job-processor.js'

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw new Error('DATABASE_URL is required for the M7 integration test')
const database = createDatabaseClient(databaseUrl)
const CURRENT_MODELS = [
  {
    id: 'fixture',
    model: 'fixture-model',
    pricing: {
      currency: 'CNY' as const,
      inputMicrounitsPerMillionTokens: 1_000_000,
      outputMicrounitsPerMillionTokens: 2_000_000,
    },
  },
]

async function createReadyCourse(
  learningPackage:
    typeof legacyCourseLearningPackage | typeof continuousCourse = validCourseLearningPackage,
) {
  const userId = randomUUID()
  const goalId = randomUUID()
  const planRunId = randomUUID()
  const planId = randomUUID()
  const taskId = randomUUID()
  const courseRunId = randomUUID()
  const now = new Date()
  await database.user.create({
    data: {
      id: userId,
      goals: {
        create: {
          id: goalId,
          title: '学习浏览器事件循环',
          currentLevel: '熟悉 Vue 3',
          deadline: new Date(now.getTime() + 30 * 86_400_000),
          weeklyMinutes: 600,
        },
      },
    },
  })
  await database.planGenerationRun.create({
    data: {
      id: planRunId,
      goalId,
      modelCatalogId: 'fixture',
      modelProvider: 'openai',
      modelName: 'fixture-model',
      promptVersion: 'plan-generation-v3',
      outputSchemaVersion: 'plan-generation-output-v3',
      deadlineAt: new Date(now.getTime() + 60_000),
    },
  })
  await database.plan.create({
    data: {
      id: planId,
      goalId,
      generationRunId: planRunId,
      status: 'ACTIVE',
      confirmedAt: now,
      stages: {
        create: {
          title: '浏览器基础',
          position: 0,
          tasks: {
            create: {
              id: taskId,
              title: '事件循环与渲染',
              description: '结合浏览器渲染理解任务调度。',
              position: 0,
              type: 'COURSE',
              state: 'IN_PROGRESS',
              estimatedMinutes: 45,
              course: { create: { status: 'READY' } },
            },
          },
        },
      },
    },
  })
  await database.knowledgePoint.create({
    data: {
      planId,
      key: 'event-loop',
      title: '事件循环',
      description: '理解任务、微任务与渲染之间的调度顺序。',
      courses: { create: { course: { connect: { taskId } }, role: 'TEACH' } },
    },
  })
  await database.courseGenerationRun.create({
    data: {
      id: courseRunId,
      course: { connect: { taskId } },
      status: 'SUCCEEDED',
      modelCatalogId: 'fixture',
      modelProvider: 'openai',
      modelName: 'fixture-model',
      pricingSnapshot: {
        currency: 'CNY',
        inputMicrounitsPerMillionTokens: 8_000_000,
        outputMicrounitsPerMillionTokens: 16_000_000,
      },
      ...('teachingSummary' in learningPackage
        ? CONTINUOUS_COURSE_VERSIONS
        : {
            promptVersion: 'course-generation-v1',
            outputSchemaVersion: 'course-generation-output-v1',
          }),
      deadlineAt: now,
      finishedAt: now,
    },
  })
  await database.courseVersion.create({
    data: {
      course: { connect: { taskId } },
      generationRun: { connect: { id: courseRunId } },
      version: 1,
      content: { sections: learningPackage.sections },
      ...('teachingSummary' in learningPackage
        ? { teachingSummary: learningPackage.teachingSummary }
        : {}),
      exerciseSet: { create: { body: learningPackage.exercises } },
    },
  })
  return { userId, taskId }
}

function input(requestId = randomUUID()) {
  return {
    requestId,
    sectionId: validCourseLearningPackage.sections[0]!.id,
    selectedText: validCourseLearningPackage.sections[0]!.explanation.replaceAll('`', ''),
    question: '为什么不会阻塞下一次渲染？',
    depth: 'CONTEXTUAL' as const,
  }
}

function processor(answer: (request: CourseQuestionRequest) => Promise<unknown>) {
  return new CourseQuestionJobProcessor(
    new CourseQuestionExecutionRepository(database),
    {
      answer: async (request) => ({
        candidate: await answer(request),
        usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
      }),
    },
    60_000,
  )
}

function exerciseInput(expectedTaskVersion = 0, correct = 4) {
  return {
    requestId: randomUUID(),
    expectedTaskVersion,
    multipleChoiceAnswers: validCourseLearningPackage.exercises.multipleChoice.map(
      (question, index) => ({
        questionId: question.id,
        optionId:
          index < correct
            ? question.correctOptionId
            : question.options.find((option) => option.id !== question.correctOptionId)!.id,
      }),
    ),
    followUpAnswer: '当前任务结束后会清空微任务队列，再进入后续渲染调度。',
  }
}

function exerciseProcessor(outcome: 'PASSED' | 'FAILED' | 'INSUFFICIENT_EVIDENCE' = 'PASSED') {
  return new CourseExerciseJobProcessor(
    new CourseExerciseExecutionRepository(database),
    {
      verify: async () => ({
        candidate: {
          outcome,
          rationale: outcome === 'PASSED' ? '理解准确。' : '解释不完整。',
          suggestions: outcome === 'PASSED' ? [] : ['补充微任务与渲染的顺序。'],
        },
        usage: { inputTokens: 40, outputTokens: 60, totalTokens: 100 },
      }),
    },
    60_000,
  )
}

async function cleanup(userId: string) {
  const questions = await database.courseQuestion.findMany({
    where: { userId },
    select: { id: true },
  })
  const submissions = await database.courseExerciseSubmission.findMany({
    where: { userId },
    select: { id: true },
  })
  await database.outboxEvent.deleteMany({
    where: {
      aggregateId: { in: [...questions, ...submissions].map((record) => record.id) },
    },
  })
  await database.user.delete({ where: { id: userId } })
}

describe('M7 queued course question execution', () => {
  beforeAll(async () => database.$connect())
  afterAll(async () => database.$disconnect())

  it('claims the persisted question, saves the answer, and skips terminal replay', async () => {
    const { userId, taskId } = await createReadyCourse()
    try {
      const accepted = await new CourseQuestionService(
        database,
        () => new Date(),
        CURRENT_MODELS,
      ).ask(userId, taskId, input())
      const contexts: CourseQuestionRequest[] = []
      const answer = vi.fn(async (request: CourseQuestionRequest) => {
        contexts.push(request)
        return { answer: '当前调用栈清空后，先处理微任务，再进入后续渲染调度。' }
      })
      const worker = processor(answer)
      await expect(worker.process({ questionId: accepted.id })).resolves.toMatchObject({
        status: 'SUCCEEDED',
      })
      await expect(worker.process({ questionId: accepted.id })).resolves.toMatchObject({
        status: 'SKIPPED',
        reason: 'TERMINAL',
      })
      expect(answer).toHaveBeenCalledOnce()
      const saved = await database.courseQuestion.findUniqueOrThrow({
        where: { id: accepted.id },
      })
      expect(saved).toMatchObject({
        status: 'SUCCEEDED',
        executionVersion: 2,
        appVersion: 'development',
        modelAccounting: {
          usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
          costMicrounits: 50,
          usageComplete: true,
          warnings: [],
        },
      })
      expect(contexts[0]?.history).toEqual([])
      expect(JSON.stringify(contexts[0])).not.toContain('correctOptionId')
      expect(JSON.stringify(contexts[0])).not.toContain('rubric')
      expect(JSON.stringify(contexts[0])).not.toContain('exercises')
    } finally {
      await cleanup(userId)
    }
  })

  it('passes the selected v5 section to Q&A and the full lesson to follow-up grading', async () => {
    const { userId, taskId } = await createReadyCourse(continuousCourse)
    try {
      const section = continuousCourse.sections[1]!
      const selectedText = 'Promise.resolve()'
      const saved = await new CourseQuestionService(database).ask(userId, taskId, {
        ...input(),
        sectionId: section.id,
        selectedText,
      })
      const answer = vi.fn<(request: CourseQuestionRequest) => Promise<unknown>>()
      answer.mockResolvedValue({ answer: '微任务。' })
      await expect(processor(answer).process({ questionId: saved.id })).resolves.toMatchObject({
        status: 'SUCCEEDED',
      })
      const request = answer.mock.calls[0]![0]
      expect(request.section).toEqual(section)
      expect(request.selectedText).toBe(selectedText)
      expect(JSON.stringify(request)).not.toMatch(
        /exercises|referenceAnswer|teachingSummary|rubric/,
      )

      const submitted = await new CourseExerciseService(database).submit(
        userId,
        taskId,
        exerciseInput(),
      )
      const claimed = await new CourseExerciseExecutionRepository(database).claimForExecution(
        submitted.id,
        new Date(),
        60_000,
      )
      if (claimed.status !== 'CLAIMED') throw new Error('Expected a claimed submission')
      expect(claimed.submission.request?.course.sections).toEqual(continuousCourse.sections)
      expect(claimed.submission.request?.question).not.toHaveProperty('referenceAnswer')
    } finally {
      await cleanup(userId)
    }
  })

  it('keeps previous answers without attaching a section to a general follow-up', async () => {
    const { userId, taskId } = await createReadyCourse()
    try {
      const service = new CourseQuestionService(database, () => new Date(), CURRENT_MODELS)
      const contexts: CourseQuestionRequest[] = []
      const worker = processor(async (request) => {
        contexts.push(request)
        return { answer: '微任务先执行。' }
      })
      const first = await service.ask(userId, taskId, input())
      await worker.process({ questionId: first.id })
      const command = { ...input(), sectionId: '', selectedText: '', question: '为什么呢？' }
      const next = await service.ask(userId, taskId, command)
      await expect(worker.process({ questionId: next.id })).resolves.toMatchObject({
        status: 'SUCCEEDED',
      })
      expect(contexts[1]).toMatchObject({
        section: null,
        selectedText: null,
        question: command.question,
        history: [{ question: first.question, answer: '微任务先执行。' }],
      })
      await expect(service.ask(userId, taskId, command)).resolves.toMatchObject({ id: next.id })
      expect((await service.history(userId, taskId)).questions).toHaveLength(2)
    } finally {
      await cleanup(userId)
    }
  })

  it('records model failure without changing course or task state', async () => {
    const { userId, taskId } = await createReadyCourse()
    try {
      const before = await database.task.findUniqueOrThrow({
        where: { id: taskId },
        select: { state: true, version: true, course: { select: { status: true } } },
      })
      const accepted = await new CourseQuestionService(
        database,
        () => new Date(),
        CURRENT_MODELS,
      ).ask(userId, taskId, input())
      const answer = vi.fn(async () => Promise.reject(new Error('upstream secret must not leak')))
      await expect(processor(answer).process({ questionId: accepted.id })).resolves.toMatchObject({
        status: 'FAILED',
      })
      expect(
        await database.task.findUniqueOrThrow({
          where: { id: taskId },
          select: { state: true, version: true, course: { select: { status: true } } },
        }),
      ).toEqual(before)
      expect(
        await database.courseQuestion.findUniqueOrThrow({ where: { id: accepted.id } }),
      ).toMatchObject({
        status: 'FAILED',
        errorCode: 'MODEL_UNAVAILABLE',
        answer: null,
        appVersion: 'development',
        modelAccounting: {
          usage: null,
          pricing: { currency: 'CNY' },
          costMicrounits: null,
          usageComplete: false,
          warnings: ['MODEL_USAGE_UNKNOWN'],
        },
      })
    } finally {
      await cleanup(userId)
    }
  })

  it('preserves supplier usage when model output validation fails', async () => {
    const { userId, taskId } = await createReadyCourse()
    try {
      const accepted = await new CourseQuestionService(
        database,
        () => new Date(),
        CURRENT_MODELS,
      ).ask(userId, taskId, input())
      const answer = vi.fn(async () => {
        throw new CourseQuestionModelError('MODEL_OUTPUT_INVALID', 'invalid output', {
          usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
        })
      })
      await expect(processor(answer).process({ questionId: accepted.id })).resolves.toMatchObject({
        status: 'FAILED',
      })
      expect(
        await database.courseQuestion.findUniqueOrThrow({ where: { id: accepted.id } }),
      ).toMatchObject({
        status: 'FAILED',
        errorCode: 'MODEL_OUTPUT_INVALID',
        appVersion: 'development',
        modelAccounting: {
          usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
          costMicrounits: 50,
          usageComplete: true,
          warnings: [],
        },
      })
    } finally {
      await cleanup(userId)
    }
  })

  it('expires an interrupted execution and rejects its late answer by version and deadline', async () => {
    const { userId, taskId } = await createReadyCourse()
    try {
      const accepted = await new CourseQuestionService(
        database,
        () => new Date(),
        CURRENT_MODELS,
      ).ask(userId, taskId, input())
      const repository = new CourseQuestionExecutionRepository(database)
      const now = new Date()
      const claimed = await repository.claimForExecution(accepted.id, now, 1_000)
      if (claimed.status !== 'CLAIMED') throw new Error('Expected a claimed question')
      await expect(repository.timeoutExpired(10, new Date(now.getTime() + 1_001))).resolves.toEqual(
        [accepted.id],
      )
      await expect(
        repository.recordSuccess(
          accepted.id,
          claimed.question.expectedVersion,
          '迟到答案',
          new Date(now.getTime() + 1_002),
        ),
      ).resolves.toMatchObject({ status: 'SKIPPED', questionStatus: 'FAILED' })
      expect(
        await database.courseQuestion.findUniqueOrThrow({ where: { id: accepted.id } }),
      ).toMatchObject({ status: 'FAILED', errorCode: 'RUN_DEADLINE_EXCEEDED', answer: null })
    } finally {
      await cleanup(userId)
    }
  })

  it('passes with three correct choices, retains critical feedback and unlocks dependents', async () => {
    const { userId, taskId } = await createReadyCourse()
    try {
      const current = await database.task.findUniqueOrThrow({
        where: { id: taskId },
        select: { stageId: true },
      })
      const nextTaskId = randomUUID()
      await database.task.create({
        data: {
          id: nextTaskId,
          stage: { connect: { id: current.stageId } },
          title: '下一门课程',
          description: '依赖当前课程。',
          position: 1,
          type: 'COURSE',
          state: 'BLOCKED',
          estimatedMinutes: 30,
          course: { create: { status: 'PENDING' } },
          prerequisites: { create: { prerequisiteTaskId: taskId } },
        },
      })
      const accepted = await new CourseExerciseService(
        database,
        () => new Date(),
        'development',
        CURRENT_MODELS,
      ).submit(userId, taskId, exerciseInput(0, 3))
      await expect(
        exerciseProcessor('FAILED').process({ submissionId: accepted.id }),
      ).resolves.toMatchObject({ status: 'SUCCEEDED' })
      await expect(
        exerciseProcessor().process({ submissionId: accepted.id }),
      ).resolves.toMatchObject({ status: 'SKIPPED', reason: 'TERMINAL' })
      expect(
        await database.productEvent.count({
          where: { deduplicationKey: `course-passed:${taskId}`, userId, taskId },
        }),
      ).toBe(1)
      expect(
        await database.courseExerciseSubmission.findUniqueOrThrow({ where: { id: accepted.id } }),
      ).toMatchObject({
        status: 'SUCCEEDED',
        appVersion: 'development',
        report: {
          passed: true,
          correctCount: 3,
          followUp: { outcome: 'FAILED', suggestions: ['补充微任务与渲染的顺序。'] },
        },
        modelAccounting: {
          usage: { inputTokens: 40, outputTokens: 60, totalTokens: 100 },
          costMicrounits: 160,
          usageComplete: true,
          warnings: [],
        },
      })
      expect(await database.task.findUniqueOrThrow({ where: { id: taskId } })).toMatchObject({
        state: 'PASSED',
        version: 1,
      })
      expect(await database.task.findUniqueOrThrow({ where: { id: nextTaskId } })).toMatchObject({
        state: 'READY',
        version: 1,
      })
    } finally {
      await cleanup(userId)
    }
  })

  it('skips the model and saves only choice evidence when the follow-up is blank', async () => {
    const { userId, taskId } = await createReadyCourse()
    try {
      const exercises = new CourseExerciseService(database)
      const submitted = await exercises.submit(userId, taskId, {
        ...exerciseInput(0, 3),
        followUpAnswer: '',
      })
      expect(await exercises.history(userId, taskId)).not.toHaveProperty('followUpReference')
      const verify = vi.fn()
      const worker = new CourseExerciseJobProcessor(
        new CourseExerciseExecutionRepository(database),
        { verify },
        60_000,
      )
      await expect(worker.process({ submissionId: submitted.id })).resolves.toMatchObject({
        status: 'SUCCEEDED',
      })
      expect(verify).not.toHaveBeenCalled()
      await expect(exercises.history(userId, taskId)).resolves.toMatchObject({
        followUpReference: {
          answer: validCourseLearningPackage.exercises.followUp.referenceAnswer,
        },
        submissions: [
          {
            answers: { followUpAnswer: '' },
            report: { correctCount: 3, passed: true, followUp: null },
          },
        ],
      })
      expect(
        await database.courseExerciseSubmission.findUniqueOrThrow({
          where: { id: submitted.id },
        }),
      ).toMatchObject({ modelAccounting: null })
      expect(await database.knowledgeMastery.findFirstOrThrow({ where: { userId } })).toMatchObject(
        {
          evidenceCount: 4,
          score: 75,
          misconceptionTags: ['选择题概念辨析'],
        },
      )
      expect(await database.task.findUniqueOrThrow({ where: { id: taskId } })).toMatchObject({
        state: 'PASSED',
      })
    } finally {
      await cleanup(userId)
    }
  })

  it.each(['invalid', 'timeout'])('keeps the course grade when feedback is %s', async (failure) => {
    const { userId, taskId } = await createReadyCourse()
    try {
      const submitted = await new CourseExerciseService(database).submit(
        userId,
        taskId,
        exerciseInput(0, 3),
      )
      const usage = { inputTokens: 12, outputTokens: 34, totalTokens: 46 }
      const verify = vi.fn(async () => {
        if (failure === 'timeout') return new Promise<never>(() => {})
        return { candidate: { outcome: 'UNKNOWN' }, usage }
      })
      const worker = new CourseExerciseJobProcessor(
        new CourseExerciseExecutionRepository(database),
        { verify },
        1_000,
      )
      await expect(worker.process({ submissionId: submitted.id })).resolves.toMatchObject({
        status: 'SUCCEEDED',
      })
      expect(verify).toHaveBeenCalledOnce()
      expect(verify).toHaveBeenCalledWith(
        expect.objectContaining({ question: legacyCourseLearningPackage.exercises.followUp }),
        expect.any(Object),
      )
      expect(
        (await new CourseExerciseService(database).history(userId, taskId)).followUpReference,
      ).toEqual({
        answer: validCourseLearningPackage.exercises.followUp.referenceAnswer,
      })
      expect(
        await database.courseExerciseSubmission.findUniqueOrThrow({
          where: { id: submitted.id },
        }),
      ).toMatchObject({
        report: { correctCount: 3, passed: true, followUp: null },
        modelAccounting: { usage: failure === 'timeout' ? null : usage },
      })
      expect(await database.knowledgeMastery.findFirstOrThrow({ where: { userId } })).toMatchObject(
        {
          evidenceCount: 4,
          score: 75,
        },
      )
      expect(await database.task.findUniqueOrThrow({ where: { id: taskId } })).toMatchObject({
        state: 'PASSED',
      })
    } finally {
      await cleanup(userId)
    }
  })

  it('keeps a failed business report in progress and accepts a corrected resubmission', async () => {
    const { userId, taskId } = await createReadyCourse()
    try {
      const exercises = new CourseExerciseService(
        database,
        () => new Date(),
        'development',
        CURRENT_MODELS,
      )
      const first = await exercises.submit(userId, taskId, exerciseInput(0, 2))
      await exerciseProcessor().process({ submissionId: first.id })
      expect(await exercises.history(userId, taskId)).not.toHaveProperty('followUpReference')
      expect(
        await database.courseExerciseSubmission.findUniqueOrThrow({ where: { id: first.id } }),
      ).toMatchObject({
        status: 'SUCCEEDED',
        report: { passed: false, correctCount: 2 },
        modelAccounting: {
          usage: { inputTokens: 40, outputTokens: 60, totalTokens: 100 },
          costMicrounits: 160,
          usageComplete: true,
        },
      })
      expect(await database.task.findUniqueOrThrow({ where: { id: taskId } })).toMatchObject({
        state: 'IN_PROGRESS',
        version: 1,
      })
      expect(
        await database.productEvent.count({ where: { eventName: 'course_passed', taskId } }),
      ).toBe(0)
      expect(
        await database.courseKnowledgeEvidence.count({ where: { submissionId: first.id } }),
      ).toBe(5)
      expect(await database.knowledgeMastery.findFirstOrThrow({ where: { userId } })).toMatchObject(
        {
          level: 'DEVELOPING',
          score: 60,
          evidenceCount: 5,
          misconceptionTags: ['选择题概念辨析'],
        },
      )

      const retry = await exercises.submit(userId, taskId, exerciseInput(1, 4))
      await exerciseProcessor().process({ submissionId: retry.id })
      expect((await exercises.history(userId, taskId)).followUpReference).toEqual({
        answer: validCourseLearningPackage.exercises.followUp.referenceAnswer,
      })
      expect(await database.task.findUniqueOrThrow({ where: { id: taskId } })).toMatchObject({
        state: 'PASSED',
        version: 2,
      })
      expect(
        await database.productEvent.count({ where: { eventName: 'course_passed', taskId } }),
      ).toBe(1)
      expect(
        await database.productEvent.count({ where: { eventName: 'exercise_submitted', taskId } }),
      ).toBe(2)
      expect(
        await database.courseKnowledgeEvidence.count({ where: { submissionId: retry.id } }),
      ).toBe(0)
      expect(await database.knowledgeMastery.findFirstOrThrow({ where: { userId } })).toMatchObject(
        {
          level: 'DEVELOPING',
          score: 60,
          evidenceCount: 5,
          misconceptionTags: ['选择题概念辨析'],
        },
      )
    } finally {
      await cleanup(userId)
    }
  })

  it('rejects finalization when the task version changed during model execution', async () => {
    const { userId, taskId } = await createReadyCourse()
    try {
      const accepted = await new CourseExerciseService(
        database,
        () => new Date(),
        'development',
        CURRENT_MODELS,
      ).submit(userId, taskId, exerciseInput())
      const repository = new CourseExerciseExecutionRepository(database)
      const claimed = await repository.claimForExecution(accepted.id, new Date(), 60_000)
      if (claimed.status !== 'CLAIMED') throw new Error('Expected a claimed submission')
      await database.task.update({ where: { id: taskId }, data: { version: { increment: 1 } } })
      const report = buildCourseExerciseReport(
        claimed.submission.exerciseSet,
        claimed.submission.answers,
        { outcome: 'PASSED', rationale: '理解准确。', suggestions: [] },
      )
      await expect(
        repository.recordSuccess(
          accepted.id,
          claimed.submission.expectedVersion,
          report,
          new Date(),
        ),
      ).resolves.toEqual({ status: 'RECORDED', submissionStatus: 'FAILED' })
      expect(
        await database.courseExerciseSubmission.findUniqueOrThrow({ where: { id: accepted.id } }),
      ).toMatchObject({ status: 'FAILED', errorCode: 'EXECUTION_CONTEXT_CHANGED' })
      expect(await database.task.findUniqueOrThrow({ where: { id: taskId } })).toMatchObject({
        state: 'IN_PROGRESS',
        version: 1,
      })
    } finally {
      await cleanup(userId)
    }
  })

  it('rejects a late passing result after archival without passing or unlocking tasks', async () => {
    const { userId, taskId } = await createReadyCourse()
    try {
      const current = await database.task.findUniqueOrThrow({
        where: { id: taskId },
        select: { stageId: true, stage: { select: { planId: true } } },
      })
      const nextTaskId = randomUUID()
      await database.task.create({
        data: {
          id: nextTaskId,
          stage: { connect: { id: current.stageId } },
          title: '归档后不能解锁的课程',
          description: '依赖当前课程。',
          position: 1,
          type: 'COURSE',
          state: 'BLOCKED',
          estimatedMinutes: 30,
          course: { create: { status: 'PENDING' } },
          prerequisites: { create: { prerequisiteTaskId: taskId } },
        },
      })
      const accepted = await new CourseExerciseService(
        database,
        () => new Date(),
        'development',
        CURRENT_MODELS,
      ).submit(userId, taskId, exerciseInput())
      const repository = new CourseExerciseExecutionRepository(database)
      const claimed = await repository.claimForExecution(accepted.id, new Date(), 60_000)
      if (claimed.status !== 'CLAIMED') throw new Error('Expected a claimed submission')
      const report = buildCourseExerciseReport(
        claimed.submission.exerciseSet,
        claimed.submission.answers,
        { outcome: 'PASSED', rationale: '理解准确。', suggestions: [] },
      )
      await database.plan.update({
        where: { id: current.stage.planId },
        data: { status: 'ARCHIVED', version: { increment: 1 } },
      })

      await expect(
        repository.recordSuccess(
          accepted.id,
          claimed.submission.expectedVersion,
          report,
          new Date(),
        ),
      ).resolves.toEqual({ status: 'RECORDED', submissionStatus: 'FAILED' })
      expect(
        await database.courseExerciseSubmission.findUniqueOrThrow({ where: { id: accepted.id } }),
      ).toMatchObject({ status: 'FAILED', errorCode: 'EXECUTION_CONTEXT_CHANGED', report: null })
      expect(await database.task.findUniqueOrThrow({ where: { id: taskId } })).toMatchObject({
        state: 'IN_PROGRESS',
        version: 0,
      })
      expect(await database.task.findUniqueOrThrow({ where: { id: nextTaskId } })).toMatchObject({
        state: 'BLOCKED',
        version: 0,
      })
      expect(
        await database.courseKnowledgeEvidence.count({ where: { submissionId: accepted.id } }),
      ).toBe(0)
    } finally {
      await cleanup(userId)
    }
  })

  it('keeps legacy exercise reports readable without inventing knowledge mappings', async () => {
    const { userId, taskId } = await createReadyCourse(legacyCourseLearningPackage)
    try {
      await database.knowledgePoint.deleteMany({ where: { plan: { goal: { userId } } } })
      const exercises = new CourseExerciseService(
        database,
        () => new Date(),
        'development',
        CURRENT_MODELS,
      )
      const accepted = await exercises.submit(userId, taskId, exerciseInput())
      await exerciseProcessor().process({ submissionId: accepted.id })

      expect(
        await database.courseExerciseSubmission.findUniqueOrThrow({ where: { id: accepted.id } }),
      ).toMatchObject({ status: 'SUCCEEDED', report: { followUp: { outcome: 'PASSED' } } })
      await expect(exercises.history(userId, taskId)).resolves.toMatchObject({
        submissions: [{ id: accepted.id, status: 'SUCCEEDED' }],
        followUpReference: { points: legacyCourseLearningPackage.exercises.followUp.rubric },
      })
      expect(
        await database.courseKnowledgeEvidence.count({ where: { submissionId: accepted.id } }),
      ).toBe(0)
      expect(await database.knowledgeMastery.count({ where: { userId } })).toBe(0)
    } finally {
      await cleanup(userId)
    }
  })
})
