import {
  COURSE_GENERATION_OUTPUT_SCHEMA_VERSION,
  COURSE_GENERATION_PROMPT_VERSION,
  MAX_SUMMARY_EXAMPLES,
  continuousCoursePackageSchema,
  courseCodeBlockSchema,
  courseKnowledgePointSchema,
  courseLearningPackageSchema,
  courseReferenceIdSchema,
  entityIdSchema,
  legacyCourseLearningPackageSchema,
  planGenerationModelSnapshotSchema,
  teachingSummarySchema,
} from '@knowledgeops/contracts'
import { z } from 'zod'

import { unwrapModelCallResponse, type ModelUsage } from '../models/model-usage.js'
import { teachingPlanSchema } from '../plan-generation/plan-generation.js'

export {
  COURSE_GENERATION_OUTPUT_SCHEMA_VERSION,
  COURSE_GENERATION_PROMPT_VERSION,
} from '@knowledgeops/contracts'

export const CONTINUOUS_COURSE_VERSIONS = {
  promptVersion: 'course-generation-v5',
  outputSchemaVersion: 'course-generation-output-v3',
} as const

// Queued v5 calls retain the original structured output contract, including repairs.
export const V5_MAX_SUMMARY_EXAMPLES = 3
export const v5TeachingSummarySchema = teachingSummarySchema.extend({
  exampleBlockIds: teachingSummarySchema.shape.exampleBlockIds.max(V5_MAX_SUMMARY_EXAMPLES),
})
const v5CourseSchema = continuousCoursePackageSchema.safeExtend({
  teachingSummary: v5TeachingSummarySchema,
})

export const COMPACT_COURSE_VERSIONS = {
  promptVersion: 'course-generation-v6',
  outputSchemaVersion: 'course-generation-output-v4',
} as const

export function requiresCourseContext(promptVersion: string) {
  return (
    promptVersion === CONTINUOUS_COURSE_VERSIONS.promptVersion ||
    promptVersion === COMPACT_COURSE_VERSIONS.promptVersion
  )
}

export const MAX_PREVIOUS_COURSES = 2
export const MAX_EXAMPLE_LENGTH = 1200
export const MAX_TOTAL_EXAMPLE_LENGTH = 2400
const routeTitle = z.string().trim().min(1).max(160)

// Normalize early T03 records on read only. New model output always uses arrays.
const singleExampleSummary = teachingSummarySchema
  .omit({ exampleBlockIds: true })
  .extend({ exampleBlockId: courseReferenceIdSchema.nullable() })
  .transform(({ exampleBlockId, ...summary }) => ({
    ...summary,
    exampleBlockIds: exampleBlockId ? [exampleBlockId] : [],
  }))
export const storedTeachingSummarySchema = z.union([teachingSummarySchema, singleExampleSummary])

const previousSource = z.strictObject({
  courseVersionId: entityIdSchema,
  title: routeTitle,
  sameScenario: z.boolean(),
})
const previousCourse = previousSource
  .extend({
    summary: teachingSummarySchema,
    examples: z
      .array(courseCodeBlockSchema.refine((block) => block.code.length <= MAX_EXAMPLE_LENGTH))
      .max(MAX_SUMMARY_EXAMPLES),
  })
  .refine(({ summary, examples }) => {
    const ids = examples.map((block) => block.id)
    return (
      new Set(ids).size === ids.length && ids.every((id) => summary.exampleBlockIds.includes(id))
    )
  }, 'Examples must be distinct and referenced by the source summary')
const singleExampleCourse = previousSource
  .extend({
    summary: singleExampleSummary,
    example: courseCodeBlockSchema.nullable(),
  })
  .transform(({ example, ...source }) => ({ ...source, examples: example ? [example] : [] }))
  .pipe(previousCourse)

const courseContextSchema = z.strictObject({
  stage: routeTitle,
  nextTitles: z.array(routeTitle).max(2),
  scenario: z.string().trim().min(1).max(240).nullable(),
  teachingPlan: teachingPlanSchema.nullable(),
  previous: z
    .array(z.union([previousCourse, singleExampleCourse]))
    .max(MAX_PREVIOUS_COURSES)
    .refine(
      (previous) =>
        previous
          .flatMap((item) => item.examples)
          .reduce((sum, block) => sum + block.code.length, 0) <= MAX_TOTAL_EXAMPLE_LENGTH,
      'Combined source examples exceed the course budget',
    ),
})

const baseRequestSchema = z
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

export const COURSE_REVIEW_POLICY = {
  review: 'course-review-v3',
  repair: 'course-repair-v3',
} as const

const reviewPolicySchema = z.union([
  z.strictObject({
    review: z.enum(['course-review-v1', 'course-review-v2']),
    repair: z.literal('course-repair-v1'),
  }),
  z.strictObject({
    review: z.enum(['course-review-v2', 'course-review-v3']),
    repair: z.literal('course-repair-v2'),
  }),
  z.strictObject({
    review: z.literal(COURSE_REVIEW_POLICY.review),
    repair: z.literal(COURSE_REVIEW_POLICY.repair),
  }),
])
export type CourseReviewPolicy = z.infer<typeof reviewPolicySchema>

export const courseContextSnapshotSchema = baseRequestSchema
  .pick({ goal: true, course: true })
  .extend({
    context: courseContextSchema,
    reviewPolicy: reviewPolicySchema.optional(),
  })

export const courseGenerationRequestSchema = baseRequestSchema
  .extend({
    context: courseContextSchema.optional(),
  })
  .refine(
    (request) =>
      requiresCourseContext(request.model.promptVersion) === (request.context !== undefined),
    'Frozen context is required only for continuous courses',
  )

export interface CourseGenerationOptions {
  signal?: AbortSignal
  maxOutputTokens?: number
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
  'blocks',
  'code',
  'language',
  'type',
  'teachingSummary',
  'concepts',
  'progress',
  'openProblem',
  'exampleBlockIds',
  'exercises',
  'multipleChoice',
  'knowledgePointId',
  'prompt',
  'options',
  'text',
  'correctOptionId',
  'correctAnswer',
  'reuse',
  'followUp',
  'knowledgePointIds',
  'rubric',
  'referenceAnswer',
  'issues',
  'category',
  'severity',
  'evidence',
  'basis',
  'path',
  'ref',
  'quote',
  'impact',
  'repairGoal',
  'replacements',
  'target',
  'content',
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
  | z.infer<typeof continuousCoursePackageSchema>
  | z.infer<typeof courseLearningPackageSchema>
  | z.infer<typeof legacyCourseLearningPackageSchema>

export function courseGenerationSchemaFor(model: CourseGenerationRequest['model']) {
  if (
    model.promptVersion === CONTINUOUS_COURSE_VERSIONS.promptVersion &&
    model.outputSchemaVersion === CONTINUOUS_COURSE_VERSIONS.outputSchemaVersion
  )
    return v5CourseSchema
  if (
    model.promptVersion === COMPACT_COURSE_VERSIONS.promptVersion &&
    model.outputSchemaVersion === COMPACT_COURSE_VERSIONS.outputSchemaVersion
  )
    return continuousCoursePackageSchema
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

export function parseCourseRequest(request: unknown) {
  const parsedRequest = courseGenerationRequestSchema.safeParse(request)
  if (!parsedRequest.success) throw new InvalidCourseGenerationRequestError()
  const schema = courseGenerationSchemaFor(parsedRequest.data.model)
  if (!schema) throw new InvalidCourseGenerationRequestError()
  return { request: parsedRequest.data, schema }
}

export function parseCourseDraft(
  { request, schema }: ReturnType<typeof parseCourseRequest>,
  candidate: unknown,
): CourseGenerationOutput {
  const parsedCandidate = schema.safeParse(candidate)
  if (!parsedCandidate.success)
    throw new InvalidCourseGenerationOutputError(courseSchemaDiagnostic(parsedCandidate.error))

  const knowledgePointIds = new Set(request.course.knowledgePoints.map((point) => point.id))
  const referencedIds = [
    ...parsedCandidate.data.exercises.multipleChoice.map((question) => question.knowledgePointId),
    ...parsedCandidate.data.exercises.followUp.knowledgePointIds,
  ]
  if (referencedIds.some((id) => !knowledgePointIds.has(id)))
    throw new InvalidCourseGenerationOutputError({ failureType: 'KNOWLEDGE_REFERENCE' })

  return parsedCandidate.data
}

export async function generateCourseCandidate(
  port: CourseGenerationPort,
  request: unknown,
  options?: CourseGenerationOptions,
): Promise<CourseGenerationOutput> {
  const parsed = parseCourseRequest(request)
  const response = unwrapModelCallResponse(await port.generate(parsed.request, options))
  options?.onUsage?.(response.usage)
  return parseCourseDraft(parsed, response.candidate)
}
