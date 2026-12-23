import {
  courseGenerationRequestSchema,
  LangChainCourseGenerator,
  singleCourseBudget,
} from '@knowledgeops/agent-core'
import * as monitoring from '@knowledgeops/observability'
import { Logger } from '@nestjs/common'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  legacyCourseLearningPackage,
  validCourseGenerationRequest,
} from '../../../packages/agent-core/test/fixtures/course-generation.js'
import { CourseGenerationJobProcessor } from '../src/course-generation/course-generation-job-processor.js'
import { CourseGenerationRunRepository } from '../src/course-generation/course-generation-run.repository.js'

const { generationRunId } = validCourseGenerationRequest
const failure = {
  status: 'TIMED_OUT',
  code: 'RUN_DEADLINE_EXCEEDED',
  message: 'private message',
} as const

function setup(count = 1) {
  const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {})
  const committed = vi.fn()
  const courseGenerationRun = {
    updateMany: vi.fn().mockResolvedValue({ count }),
    update: vi.fn().mockResolvedValue({ modelName: 'test-model' }),
    findUnique: vi.fn().mockResolvedValue({ status: 'SUCCEEDED' }),
  }
  const repository = new CourseGenerationRunRepository({
    async $transaction(callback: (tx: unknown) => Promise<unknown>) {
      const result = await callback({ courseGenerationRun })
      committed()
      return result
    },
  } as never)
  return { repository, log, committed, courseGenerationRun }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await monitoring.closeNodeSentry()
})

describe('course generation failure monitoring', () => {
  it('reports the committed run once through a local Sentry transport without the model response', async () => {
    const { repository, log, committed, courseGenerationRun } = setup()
    const envelopes: unknown[] = []
    monitoring.initNodeSentry({
      dsn: 'https://public@o0.ingest.sentry.io/1',
      service: 'worker',
      environment: 'test',
      release: 'test-release',
      transport: () => ({
        send: async (envelope) => {
          envelopes.push(envelope)
          return {}
        },
        flush: async () => true,
      }),
    })
    vi.spyOn(repository, 'saveAccounting').mockResolvedValue()
    vi.spyOn(repository, 'claimForExecution').mockResolvedValue({
      status: 'CLAIMED',
      run: {
        budget: singleCourseBudget(),
        generationRunId,
        deadlineAt: new Date(Date.now() + 60_000),
        expectedVersion: 1,
        request: courseGenerationRequestSchema.parse(validCourseGenerationRequest),
      },
    })
    const invoke = vi.fn().mockResolvedValue({
      parsed: null,
      raw: {
        content: JSON.stringify({ ...legacyCourseLearningPackage, 'private-key': 'private body' }),
        response_metadata: { finish_reason: 'stop' },
        usage_metadata: { input_tokens: 15, output_tokens: 23, total_tokens: 38 },
      },
    })
    const generator = new LangChainCourseGenerator(
      { apiKey: 'private key', structuredOutputMethod: 'jsonMode' },
      () => ({ withStructuredOutput: () => ({ invoke }) }) as never,
    )
    const processor = new CourseGenerationJobProcessor(repository, generator, {
      execute: vi.fn(),
    } as never)
    await expect(processor.process({ generationRunId })).resolves.toEqual({
      generationRunId,
      status: 'FAILED',
    })
    await monitoring.closeNodeSentry()

    expect(invoke).toHaveBeenCalledOnce()
    expect(courseGenerationRun.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'FAILED',
          errorCode: 'MODEL_OUTPUT_INVALID',
          modelAccounting: expect.objectContaining({
            usage: { inputTokens: 15, outputTokens: 23, totalTokens: 38 },
          }),
        }),
      }),
    )
    expect(log).toHaveBeenCalledOnce()
    expect(committed).toHaveBeenCalledBefore(log)
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'course_generation_failed',
        generationRunId,
        diagnostic: expect.objectContaining({ failureType: 'SCHEMA_VALIDATION' }),
      }),
    )
    expect(envelopes).toHaveLength(1)
    const serialized = JSON.stringify(envelopes)
    for (const [key, value] of Object.entries({
      service: 'worker',
      generationRunId,
      errorCode: 'MODEL_OUTPUT_INVALID',
      model: 'test-model',
      failureType: 'SCHEMA_VALIDATION',
      finishReason: 'stop',
      outputTokens: '23',
      validationPath: 'exercises.followUp.referenceAnswer',
      validationCode: 'invalid_type',
    }))
      expect(serialized).toContain(JSON.stringify(key) + ':' + JSON.stringify(value))
    const output = JSON.stringify([envelopes, log.mock.calls])
    expect(output).not.toContain('private')
    expect(output).not.toContain(legacyCourseLearningPackage.sections[0].title)
  })

  it('does not report a lost race or rolled-back transition', async () => {
    const { repository, log, courseGenerationRun } = setup(0)
    const capture = vi.spyOn(monitoring, 'captureNodeException')
    const record = () => repository.recordFailure(generationRunId, 1, failure, new Date(), true)
    await expect(record()).resolves.toMatchObject({ status: 'SKIPPED' })
    courseGenerationRun.updateMany.mockResolvedValueOnce({ count: 1 })
    courseGenerationRun.update.mockRejectedValueOnce(new Error('rollback'))
    await expect(record()).rejects.toThrow('rollback')
    expect(capture).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
  })

  it('keeps a committed timeout even if both monitoring sinks throw', async () => {
    const { repository, log } = setup()
    const offline = () => {
      throw new Error('offline')
    }
    log.mockImplementation(offline)
    const capture = vi.spyOn(monitoring, 'captureNodeException').mockImplementation(offline)
    await expect(
      repository.recordFailure(generationRunId, 1, failure, new Date(), true),
    ).resolves.toEqual({ status: 'RECORDED', runStatus: 'TIMED_OUT' })
    expect(capture).toHaveBeenCalledOnce()
    expect(JSON.stringify(capture.mock.calls)).not.toContain('private')
  })
})
