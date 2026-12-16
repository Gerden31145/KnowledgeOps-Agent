import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { submitCourseExerciseInputSchema } from '../src/http/course-exercise.js'

const command = {
  requestId: randomUUID(),
  expectedTaskVersion: 0,
  multipleChoiceAnswers: ['one', 'two', 'three', 'four'].map((questionId) => ({
    questionId,
    optionId: 'a',
  })),
}

describe('course exercise submissions', () => {
  it('normalizes omitted, empty and whitespace-only follow-ups to the same command', () => {
    const parsed = submitCourseExerciseInputSchema.parse(command)
    expect(parsed.followUpAnswer).toBe('')
    for (const followUpAnswer of ['', '  \n\t ']) {
      expect(submitCourseExerciseInputSchema.parse({ ...command, followUpAnswer })).toEqual(parsed)
    }
  })

  it('still requires four distinct choices and validates non-empty follow-ups', () => {
    const answers = command.multipleChoiceAnswers
    for (const multipleChoiceAnswers of [answers.slice(1), [...answers.slice(1), answers[1]]]) {
      expect(
        submitCourseExerciseInputSchema.safeParse({ ...command, multipleChoiceAnswers }).success,
      ).toBe(false)
    }
    for (const followUpAnswer of [' 字 ', '字'.repeat(8_001)]) {
      expect(
        submitCourseExerciseInputSchema.safeParse({ ...command, followUpAnswer }).success,
      ).toBe(false)
    }
  })
})
