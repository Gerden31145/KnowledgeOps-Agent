import { z } from 'zod'

import { entityIdSchema } from '../shared/primitives.js'
import { courseReadingBlocks, visibleBlockText, visibleRichText } from './course-reading.js'

export const COURSE_GENERATION_PROMPT_VERSION = 'course-generation-v4'
export const COURSE_GENERATION_OUTPUT_SCHEMA_VERSION = 'course-generation-output-v2'
export const COURSE_STATUSES = ['PENDING', 'GENERATING', 'READY', 'FAILED'] as const
export const COURSE_KNOWLEDGE_ROLES = ['TEACH', 'REVIEW'] as const

export const courseStatusSchema = z.enum(COURSE_STATUSES)
export const courseKnowledgeRoleSchema = z.enum(COURSE_KNOWLEDGE_ROLES)
export const courseReferenceIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,63}$/)
  .describe('A stable lowercase identifier local to the plan or learning package')

export const courseKnowledgePointSchema = z
  .object({
    id: courseReferenceIdSchema,
    title: z.string().trim().min(2).max(120),
    description: z.string().trim().min(5).max(500),
  })
  .strict()

export const courseSectionSchema = z
  .object({
    id: courseReferenceIdSchema,
    title: z.string().trim().min(2).max(160),
    explanation: z.string().trim().min(20).max(4_000),
    scenario: z.string().trim().min(10).max(2_000),
    example: z.string().trim().min(5).max(2_000),
    misconception: z.string().trim().min(5).max(1_000),
  })
  .strict()

export const multipleChoiceQuestionSchema = z
  .object({
    id: courseReferenceIdSchema,
    knowledgePointId: courseReferenceIdSchema,
    prompt: z.string().trim().min(5).max(1_000),
    options: z
      .array(
        z
          .object({
            id: courseReferenceIdSchema,
            text: z.string().trim().min(1).max(500),
          })
          .strict(),
      )
      .length(4),
    correctOptionId: courseReferenceIdSchema,
    explanation: z.string().trim().min(5).max(1_000),
  })
  .strict()
  .superRefine((question, context) => {
    const optionIds = new Set(question.options.map((option) => option.id))
    if (optionIds.size !== question.options.length) {
      context.addIssue({
        code: 'custom',
        message: 'Option IDs must be unique within a question',
        path: ['options'],
      })
    }
    if (!optionIds.has(question.correctOptionId)) {
      context.addIssue({
        code: 'custom',
        message: 'The correct answer must refer to an existing option',
        path: ['correctOptionId'],
      })
    }
  })

export const followUpExerciseSchema = z
  .object({
    id: courseReferenceIdSchema,
    knowledgePointIds: z.array(courseReferenceIdSchema).min(1).max(3),
    prompt: z.string().trim().min(10).max(1_000),
    rubric: z.array(z.string().trim().min(5).max(500)).min(1).max(4),
  })
  .strict()

export const followUpReferenceAnswerSchema = z.string().trim().min(10).max(4_000)

const legacyExerciseSetSchema = z
  .object({
    multipleChoice: z.array(multipleChoiceQuestionSchema).length(4),
    followUp: followUpExerciseSchema,
  })
  .strict()

// 持久化题库兼容旧版本，新出题时则强制提供参考答案。
export const exerciseSetBodySchema = legacyExerciseSetSchema.extend({
  followUp: followUpExerciseSchema.extend({
    referenceAnswer: followUpReferenceAnswerSchema.optional(),
  }),
})

function checkPackageIds(
  learningPackage: {
    sections: { id: string }[]
    exercises: z.infer<typeof legacyExerciseSetSchema>
  },
  context: z.RefinementCtx,
) {
  const sectionIds = new Set(learningPackage.sections.map((section) => section.id))
  if (sectionIds.size !== learningPackage.sections.length) {
    context.addIssue({
      code: 'custom',
      message: 'Section IDs must be unique',
      path: ['sections'],
    })
  }
  const questionIds = new Set(
    learningPackage.exercises.multipleChoice.map((question) => question.id),
  )
  if (questionIds.size !== learningPackage.exercises.multipleChoice.length) {
    context.addIssue({
      code: 'custom',
      message: 'Question IDs must be unique',
      path: ['exercises', 'multipleChoice'],
    })
  }
  if (questionIds.has(learningPackage.exercises.followUp.id)) {
    context.addIssue({
      code: 'custom',
      message: 'The follow-up question ID must be unique',
      path: ['exercises', 'followUp', 'id'],
    })
  }
}

export const legacyCourseLearningPackageSchema = z
  .object({
    sections: z.array(courseSectionSchema).min(3).max(6),
    exercises: legacyExerciseSetSchema,
  })
  .strict()
  .superRefine(checkPackageIds)

const generatedExercisesSchema = legacyExerciseSetSchema.extend({
  followUp: followUpExerciseSchema.extend({ referenceAnswer: followUpReferenceAnswerSchema }),
})

export const courseLearningPackageSchema = legacyCourseLearningPackageSchema
  .safeExtend({ exercises: generatedExercisesSchema })
  .superRefine(checkReferenceAnswer)

export const courseCodeBlockSchema = z.strictObject({
  type: z.literal('code'),
  id: courseReferenceIdSchema,
  language: z.enum([
    'javascript',
    'typescript',
    'jsx',
    'tsx',
    'vue',
    'html',
    'xml',
    'css',
    'json',
    'shell',
    'markdown',
    'java',
    'go',
    'rust',
    'python',
    'sql',
  ]),
  code: z.string().max(2_000).regex(/\S/),
})

const maxSections = 6
const maxBlocksPerSection = 8
export const flexibleCourseSectionSchema = z.strictObject({
  id: courseReferenceIdSchema,
  title: courseSectionSchema.shape.title,
  blocks: z
    .array(
      z.union([
        z.strictObject({
          type: z.enum(['text', 'hint']),
          text: z.string().trim().min(1).max(2_000),
        }),
        courseCodeBlockSchema,
      ]),
    )
    .min(1)
    .max(maxBlocksPerSection)
    .refine(
      (blocks) => blocks.some((block) => block.type === 'text'),
      'Each section needs explanatory text',
    ),
})

// 两种格式只在读取已发布的课程时兼容。生成时仍按 Run 版本严格校验。
export const readableCourseSectionSchema = z.union([
  courseSectionSchema,
  flexibleCourseSectionSchema,
])
export const courseContentSchema = z.strictObject({
  sections: z
    .array(readableCourseSectionSchema)
    .refine(
      (sections) => new Set(sections.map(({ id }) => id)).size === sections.length,
      'Section IDs must be unique',
    ),
})

// Every section needs at least one text block. All remaining blocks can be referenced.
export const MAX_SUMMARY_EXAMPLES = maxSections * (maxBlocksPerSection - 1)
export const teachingSummarySchema = z.strictObject({
  concepts: z.array(z.string().trim().min(1).max(80)).min(1).max(4),
  progress: z.string().trim().min(1).max(240),
  openProblem: z.string().trim().min(1).max(240).nullable(),
  exampleBlockIds: z
    .array(courseReferenceIdSchema)
    .max(MAX_SUMMARY_EXAMPLES)
    .refine((ids) => new Set(ids).size === ids.length, 'Example IDs must be unique'),
})

// 仅在生成时检查完整答案。忽略排版和块间空白，不改变选文校验或历史课程读取。
function checkReferenceAnswer(
  {
    sections,
    exercises,
    teachingSummary,
  }: {
    sections: CourseSection[]
    exercises: z.infer<typeof generatedExercisesSchema>
    teachingSummary?: z.infer<typeof teachingSummarySchema>
  },
  context: z.RefinementCtx,
) {
  const { followUp, multipleChoice } = exercises
  const answer = followUp.referenceAnswer
  const compact = (value: string) => value.replace(/\s+/gu, '')
  const visibleAnswer = compact(visibleRichText(answer))
  const material = [
    followUp.prompt,
    ...multipleChoice.flatMap(({ prompt, options }) => [
      prompt,
      ...options.map(({ text }) => text),
    ]),
  ]
  if (teachingSummary) {
    material.push(
      ...teachingSummary.concepts,
      teachingSummary.progress,
      teachingSummary.openProblem ?? '',
    )
  }
  const containsAnswer = (text: string) =>
    visibleAnswer.length > 0 && compact(text).includes(visibleAnswer)
  // 同一小节的块能连续阅读。独立的题干、选项和摘要字段分别检查，避免拼出无关答案。
  const copied =
    sections.some((section) => {
      const blocks = courseReadingBlocks(section)
      return (
        section.title.includes(answer) ||
        blocks.some((block) =>
          (block.type === 'code' ? block.code : block.text).includes(answer),
        ) ||
        containsAnswer(section.title + blocks.map(visibleBlockText).join(''))
      )
    }) || material.some((text) => text.includes(answer) || containsAnswer(visibleRichText(text)))
  if (copied) {
    context.addIssue({
      code: 'custom',
      path: ['exercises', 'followUp', 'referenceAnswer'],
      message: 'Reference answer copied into lesson material',
    })
  }
}

export const continuousCoursePackageSchema = z
  .strictObject({
    sections: z.array(flexibleCourseSectionSchema).min(3).max(maxSections),
    teachingSummary: teachingSummarySchema,
    exercises: generatedExercisesSchema,
  })
  .superRefine(checkPackageIds)
  .superRefine(checkReferenceAnswer)
  .superRefine(({ sections, teachingSummary }, context) => {
    const codes = new Set<string>()
    sections.forEach(({ blocks }, i) =>
      blocks.forEach((block, j) => {
        if (block.type !== 'code') return
        if (codes.has(block.id))
          context.addIssue({
            code: 'custom',
            path: ['sections', i, 'blocks', j, 'id'],
            message: 'Duplicate code ID',
          })
        codes.add(block.id)
      }),
    )
    teachingSummary.exampleBlockIds.forEach((id, index) => {
      if (!codes.has(id))
        context.addIssue({
          code: 'custom',
          path: ['teachingSummary', 'exampleBlockIds', index],
          message: 'Unknown code ID',
        })
    })
  })

export const publicMultipleChoiceQuestionSchema = z
  .object({
    id: courseReferenceIdSchema,
    knowledgePointId: courseReferenceIdSchema,
    prompt: z.string(),
    options: z
      .array(z.object({ id: courseReferenceIdSchema, text: z.string() }).strict())
      .length(4),
  })
  .strict()
export const publicExerciseSetSchema = z
  .object({
    multipleChoice: z.array(publicMultipleChoiceQuestionSchema).length(4),
    followUp: z
      .object({
        id: courseReferenceIdSchema,
        knowledgePointIds: z.array(courseReferenceIdSchema).min(1).max(3),
        prompt: z.string(),
      })
      .strict(),
  })
  .strict()

export function toPublicExerciseSet(value: unknown): PublicExerciseSet {
  const exerciseSet = exerciseSetBodySchema.parse(value)
  return {
    multipleChoice: exerciseSet.multipleChoice.map((question) => ({
      id: question.id,
      knowledgePointId: question.knowledgePointId,
      prompt: question.prompt,
      options: question.options.map((option) => ({ id: option.id, text: option.text })),
    })),
    followUp: {
      id: exerciseSet.followUp.id,
      knowledgePointIds: exerciseSet.followUp.knowledgePointIds,
      prompt: exerciseSet.followUp.prompt,
    },
  }
}

export const courseGenerationSummarySchema = z
  .object({
    status: courseStatusSchema,
    generationRunId: entityIdSchema.nullable(),
    generationQueuedAt: z.iso.datetime().nullable(),
    error: z
      .object({
        code: z.string().trim().min(1).max(64),
        message: z.string().trim().min(1).max(500),
      })
      .strict()
      .nullable(),
  })
  .strict()

export type CourseStatus = z.infer<typeof courseStatusSchema>
export type CourseKnowledgeRole = z.infer<typeof courseKnowledgeRoleSchema>
export type CourseKnowledgePoint = z.infer<typeof courseKnowledgePointSchema>
export type CourseSection = z.infer<typeof readableCourseSectionSchema>
export type ExerciseSetBody = z.infer<typeof exerciseSetBodySchema>
export type PublicExerciseSet = z.infer<typeof publicExerciseSetSchema>
export type CourseLearningPackage = z.infer<typeof courseLearningPackageSchema>
export type CourseGenerationSummary = z.infer<typeof courseGenerationSummarySchema>
