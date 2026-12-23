import { courseQuestionDepthSchema, readableCourseSectionSchema } from '@knowledgeops/contracts'
import { z } from 'zod'

import { unwrapModelCallResponse, type ModelUsage } from '../models/model-usage.js'

export const COURSE_QUESTION_PROMPT_VERSION = 'course-question-v3'
export const COURSE_QUESTION_OUTPUT_SCHEMA_VERSION = 'course-question-output-v1'

export const COURSE_QUESTION_POLICIES = {
  QUICK: {
    historyLimit: 0,
    maxAnswerCharacters: 500,
    maxOutputTokens: 512,
    instruction:
      'Answer directly and briefly. Focus on the immediate question and at most one necessary caveat. Skip headings. Use a tiny snippet or a short list only if clearer than prose.',
  },
  CONTEXTUAL: {
    historyLimit: 4,
    maxAnswerCharacters: 1_500,
    maxOutputTokens: 1_024,
    instruction:
      'Connect the concept to the learner’s situation. When helpful, walk through one concrete example, showing what happens and why. Use a short list, heading or comparison table if it makes the explanation easier to follow.',
  },
  DEEP: {
    historyLimit: 6,
    maxAnswerCharacters: 3_500,
    maxOutputTokens: 2_048,
    instruction:
      'Explain the core mechanism step by step through a realistic example. Trace the relevant inputs and results, then address a useful boundary case or misconception. Use headings for longer explanations, related snippets or a comparison table when helpful. Stay focused on the question.',
  },
} as const

export const courseQuestionAnswerSchema = z
  .object({ answer: z.string().trim().min(1).max(3_500) })
  .strict()

export const courseQuestionModelSchema = z
  .object({
    catalogId: z.string().trim().min(1).max(100),
    provider: z.literal('openai'),
    modelName: z.string().trim().min(1).max(160),
    reasoningEffort: z.enum(['low', 'high', 'max']).nullable(),
  })
  .strict()

export const courseQuestionRequestSchema = z
  .object({
    model: courseQuestionModelSchema,
    goal: z.string().trim().min(1).max(160),
    course: z
      .object({
        title: z.string().trim().min(1).max(160),
        description: z.string().trim().min(1).max(1_000),
      })
      .strict(),
    section: readableCourseSectionSchema.nullable(),
    selectedText: z.string().trim().min(2).max(2_000).nullable(),
    question: z.string().trim().min(2).max(1_000),
    depth: courseQuestionDepthSchema,
    history: z
      .array(z.object({ question: z.string().max(1_000), answer: z.string().max(3_500) }).strict())
      .max(6),
  })
  .strict()
  .refine(({ section, selectedText }) => (section === null) === (selectedText === null))

export interface CourseQuestionOptions {
  signal?: AbortSignal
  onUsage?: (usage: ModelUsage | null) => void
}

export interface CourseQuestionPort {
  answer(request: CourseQuestionRequest, options?: CourseQuestionOptions): Promise<unknown>
}

export class InvalidCourseQuestionRequestError extends Error {
  override readonly name = 'InvalidCourseQuestionRequestError'
}

export class InvalidCourseQuestionAnswerError extends Error {
  override readonly name = 'InvalidCourseQuestionAnswerError'
}

export type CourseQuestionRequest = z.infer<typeof courseQuestionRequestSchema>
export type CourseQuestionAnswer = z.infer<typeof courseQuestionAnswerSchema>

export async function generateCourseQuestionAnswer(
  port: CourseQuestionPort,
  request: unknown,
  options?: CourseQuestionOptions,
): Promise<CourseQuestionAnswer> {
  const parsedRequest = courseQuestionRequestSchema.safeParse(request)
  if (!parsedRequest.success) throw new InvalidCourseQuestionRequestError()
  const policy = COURSE_QUESTION_POLICIES[parsedRequest.data.depth]
  if (parsedRequest.data.history.length > policy.historyLimit)
    throw new InvalidCourseQuestionRequestError()

  const response = unwrapModelCallResponse(await port.answer(parsedRequest.data, options))
  options?.onUsage?.(response.usage)
  const parsedAnswer = courseQuestionAnswerSchema.safeParse(response.candidate)
  if (!parsedAnswer.success || parsedAnswer.data.answer.length > policy.maxAnswerCharacters)
    throw new InvalidCourseQuestionAnswerError()
  return parsedAnswer.data
}
