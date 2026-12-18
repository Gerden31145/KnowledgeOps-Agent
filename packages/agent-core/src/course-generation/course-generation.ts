import {
  COURSE_GENERATION_OUTPUT_SCHEMA_VERSION,
  COURSE_GENERATION_PROMPT_VERSION,
  courseKnowledgePointSchema,
  courseLearningPackageSchema,
  entityIdSchema,
  legacyCourseLearningPackageSchema,
  planGenerationModelSnapshotSchema,
} from '@knowledgeops/contracts'
import { z } from 'zod'

import { unwrapModelCallResponse, type ModelUsage } from '../models/model-usage.js'

export {
  COURSE_GENERATION_OUTPUT_SCHEMA_VERSION,
  COURSE_GENERATION_PROMPT_VERSION,
} from '@knowledgeops/contracts'

export const courseGenerationRequestSchema = z
  .object({
    generationRunId: entityIdSchema,
    model: planGenerationModelSnapshotSchema,
    goal: z
      .object({
        title: z.string().trim().min(1).max(160),
        currentLevel: z.string().trim().min(1).max(500),
      })
      .strict(),
    course: z
      .object({
        taskId: entityIdSchema,
        title: z.string().trim().min(3).max(160),
        description: z.string().trim().min(10).max(1_000),
        estimatedMinutes: z.number().int().min(15).max(480),
        knowledgePoints: z.array(courseKnowledgePointSchema).min(1).max(4),
      })
      .strict(),
    review: z
      .array(
        z
          .object({
            knowledgePointId: entityIdSchema,
            key: z.string().trim().min(1).max(64),
            title: z.string().trim().min(2).max(120),
            mastery: z.enum(['WEAK', 'DEVELOPING']),
            misconceptionTags: z.array(z.string().trim().min(1).max(100)).max(3),
          })
          .strict(),
      )
      .max(2),
  })
  .strict()

export interface CourseGenerationOptions {
  signal?: AbortSignal
  onUsage?: (usage: ModelUsage | null) => void
}

export interface CourseGenerationPort {
  generate(request: CourseGenerationRequest, options?: CourseGenerationOptions): Promise<unknown>
}

export class InvalidCourseGenerationRequestError extends Error {
  override readonly name = 'InvalidCourseGenerationRequestError'
}

export class InvalidCourseGenerationOutputError extends Error {
  override readonly name = 'InvalidCourseGenerationOutputError'

  constructor(readonly diagnostic: CourseOutputDiagnostic) {
    super('Invalid course learning package')
  }
}

export interface CourseOutputDiagnostic {
  failureType:
    'TRUNCATED' | 'JSON_PARSE' | 'SCHEMA_VALIDATION' | 'PARSER_REJECTED' | 'KNOWLEDGE_REFERENCE'
  finishReason?: string
  schemaIssues?: { path: string; code: string }[]
}

// Only report static schema fields and array indices. Unknown keys and issue messages can contain model text.
const courseFields = new Set([
  'sections',
  'id',
  'title',
  'explanation',
  'scenario',
  'example',
  'misconception',
  'exercises',
  'multipleChoice',
  'knowledgePointId',
  'prompt',
  'options',
  'text',
  'correctOptionId',
  'followUp',
  'knowledgePointIds',
  'rubric',
  'referenceAnswer',
])

export function courseSchemaDiagnostic(error: z.core.$ZodError): CourseOutputDiagnostic {
  return {
    failureType: 'SCHEMA_VALIDATION',
    schemaIssues: error.issues.slice(0, 5).map(({ path, code }) => ({
      path:
        path
          .slice(0, 8)
          .map((part) =>
            typeof part === 'number' || (typeof part === 'string' && courseFields.has(part))
              ? part
              : '?',
          )
          .join('.') || '<root>',
      code,
    })),
  }
}

export type CourseGenerationRequest = z.infer<typeof courseGenerationRequestSchema>
export type CourseGenerationOutput =
  z.infer<typeof courseLearningPackageSchema> | z.infer<typeof legacyCourseLearningPackageSchema>

export function courseGenerationSchemaFor(model: CourseGenerationRequest['model']) {
  if (
    ['course-generation-v3', COURSE_GENERATION_PROMPT_VERSION].includes(model.promptVersion) &&
    model.outputSchemaVersion === COURSE_GENERATION_OUTPUT_SCHEMA_VERSION
  )
    return courseLearningPackageSchema
  if (
    ['course-generation-v1', 'course-generation-v2'].includes(model.promptVersion) &&
    model.outputSchemaVersion === 'course-generation-output-v1'
  )
    return legacyCourseLearningPackageSchema
  return null
}

export async function generateCourseCandidate(
  port: CourseGenerationPort,
  request: unknown,
  options?: CourseGenerationOptions,
): Promise<CourseGenerationOutput> {
  const parsedRequest = courseGenerationRequestSchema.safeParse(request)
  if (!parsedRequest.success) throw new InvalidCourseGenerationRequestError()
  const schema = courseGenerationSchemaFor(parsedRequest.data.model)
  if (!schema) throw new InvalidCourseGenerationRequestError()

  const response = unwrapModelCallResponse(await port.generate(parsedRequest.data, options))
  options?.onUsage?.(response.usage)
  const parsedCandidate = schema.safeParse(response.candidate)
  if (!parsedCandidate.success)
    throw new InvalidCourseGenerationOutputError(courseSchemaDiagnostic(parsedCandidate.error))

  const knowledgePointIds = new Set(
    parsedRequest.data.course.knowledgePoints.map((point) => point.id),
  )
  const referencedIds = [
    ...parsedCandidate.data.exercises.multipleChoice.map((question) => question.knowledgePointId),
    ...parsedCandidate.data.exercises.followUp.knowledgePointIds,
  ]
  if (referencedIds.some((id) => !knowledgePointIds.has(id)))
    throw new InvalidCourseGenerationOutputError({ failureType: 'KNOWLEDGE_REFERENCE' })

  return parsedCandidate.data
}
