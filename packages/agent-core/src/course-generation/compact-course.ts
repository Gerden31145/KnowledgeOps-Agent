import {
  continuousCoursePackageSchema,
  courseCodeBlockSchema,
  flexibleCourseSectionSchema,
  multipleChoiceQuestionSchema,
  teachingSummarySchema,
} from '@knowledgeops/contracts'
import { z } from 'zod'

const letters = ['A', 'B', 'C', 'D'] as const
const question = multipleChoiceQuestionSchema.shape
const option = question.options.element.shape.text
const prose = flexibleCourseSectionSchema.shape.blocks.element.options[0]
const code = courseCodeBlockSchema.omit({ id: true }).extend({ reuse: z.boolean() })

// Only the v6 draft call uses this shape. Review, repair and persistence use the full package.
export const compactCourseSchema = z.strictObject({
  sections: z
    .array(
      z.strictObject({
        title: flexibleCourseSectionSchema.shape.title,
        blocks: z
          .array(z.union([prose, code]))
          .min(1)
          .max(8),
      }),
    )
    .min(3)
    .max(6),
  teachingSummary: teachingSummarySchema.omit({ exampleBlockIds: true }),
  multipleChoice: z
    .array(
      z.strictObject({
        knowledgePointId: question.knowledgePointId,
        prompt: question.prompt,
        options: z
          .strictObject({ A: option, B: option, C: option, D: option })
          .refine((values) => new Set(Object.values(values)).size === letters.length),
        correctAnswer: z.enum(letters),
        explanation: question.explanation,
      }),
    )
    .length(4),
  followUp: continuousCoursePackageSchema.shape.exercises.shape.followUp
    .omit({ id: true })
    .refine(
      ({ knowledgePointIds }) => new Set(knowledgePointIds).size === knowledgePointIds.length,
    ),
})

export function assembleCompactCourse(draft: z.infer<typeof compactCourseSchema>) {
  const exampleBlockIds: string[] = []
  let codeNumber = 0
  const sections = draft.sections.map(({ title, blocks }, index) => ({
    id: `section-${index + 1}`,
    title,
    blocks: blocks.map((block) => {
      if (block.type !== 'code') return block
      const { reuse, ...source } = block
      const id = `code-${++codeNumber}`
      if (reuse) exampleBlockIds.push(id)
      return { ...source, id }
    }),
  }))
  const multipleChoice = draft.multipleChoice.map(({ options, correctAnswer, ...item }, index) => ({
    ...item,
    id: `choice-${index + 1}`,
    options: letters.map((letter) => ({ id: letter.toLowerCase(), text: options[letter] })),
    correctOptionId: correctAnswer.toLowerCase(),
  }))
  return continuousCoursePackageSchema.safeParse({
    sections,
    teachingSummary: { ...draft.teachingSummary, exampleBlockIds },
    exercises: { multipleChoice, followUp: { ...draft.followUp, id: 'follow-up' } },
  })
}
