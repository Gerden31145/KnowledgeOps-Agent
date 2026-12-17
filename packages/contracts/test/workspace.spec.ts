import {
  acceptanceCriterionSummarySchema,
  askCourseQuestionInputSchema,
  learningGoalResponseSchema,
  planDetailResponseSchema,
  taskDetailResponseSchema,
  toPublicExerciseSet,
  todayTasksResponseSchema,
} from '../src/index.js'
import { describe, expect, it } from 'vitest'

const ids = {
  criterion: '87254c48-8e51-4613-a5ca-205834422f71',
  goal: 'fedfb2e2-8f0e-4830-8240-f198cecabd95',
  plan: '1e3d67ef-0353-413a-a921-a837e0c6fd75',
  run: '2359b0ab-c51e-40df-ac45-7e52e79c8380',
  stage: '678c8536-258d-4744-a900-5ad18f39c6be',
  task: 'b2d6af47-6f36-4051-880c-58fa486020f8',
}

const task = {
  id: ids.task,
  title: 'Explain the event loop',
  description: 'Write a note about tasks, microtasks, and rendering.',
  position: 0,
  type: 'MARKDOWN_NOTE',
  estimatedMinutes: 90,
  suggestedSteps: ['Draw an execution timeline'],
  targetPath: 'notes/event-loop.md',
  state: 'READY',
  version: 1,
  prerequisiteTaskIds: [],
  course: null,
  criteria: [
    {
      id: ids.criterion,
      type: 'SECTION_PRESENT',
      description: 'Contains a section comparing tasks and microtasks.',
      parameterDescription: null,
      required: true,
      position: 0,
    },
  ],
} as const

describe('workspace HTTP contracts', () => {
  it('allows a course question without a passage but rejects partial selections', () => {
    const input = { requestId: ids.run, question: '接下来呢？', sectionId: '', selectedText: '' }
    expect(askCourseQuestionInputSchema.parse(input)).toMatchObject(input)
    expect(askCourseQuestionInputSchema.safeParse({ ...input, sectionId: 'stack' }).success).toBe(
      false,
    )
    expect(askCourseQuestionInputSchema.safeParse({ ...input, selectedText: '原文' }).success).toBe(
      false,
    )
  })

  it('accepts older responses without parameter text without inventing a check', () => {
    const legacy = { ...task.criteria[0], parameterDescription: undefined }
    expect(acceptanceCriterionSummarySchema.parse(legacy).parameterDescription).toBeNull()
  })

  it('accepts a browser-safe learning goal receipt', () => {
    expect(
      learningGoalResponseSchema.parse({
        id: ids.goal,
        title: 'Prepare for frontend interviews',
        currentLevel: 'Comfortable with Vue 3',
        deadline: '2026-09-20',
        weeklyMinutes: 600,
        createdAt: '2026-09-04T08:00:00.000Z',
      }),
    ).toMatchObject({ id: ids.goal, deadline: '2026-09-20' })
  })

  it('accepts an ordered plan graph and rejects hidden persistence fields', () => {
    const response = {
      id: ids.plan,
      version: 1,
      status: 'DRAFT',
      confirmedAt: null,
      goal: {
        id: ids.goal,
        title: 'Prepare for frontend interviews',
        deadline: '2026-09-20',
        weeklyMinutes: 600,
      },
      stages: [{ id: ids.stage, title: 'JavaScript foundations', position: 0, tasks: [task] }],
    }

    expect(planDetailResponseSchema.parse(response)).toEqual(response)
    expect(() =>
      planDetailResponseSchema.parse({ ...response, modelProvider: 'must-stay-server-side' }),
    ).toThrow()
  })

  it.each(['IN_PROGRESS', 'VERIFYING'])(
    'keeps a %s task visible in today and task-detail views',
    (state) => {
      expect(
        todayTasksResponseSchema.parse({
          plan: { id: ids.plan, status: 'ACTIVE' },
          tasks: [
            {
              id: ids.task,
              planId: ids.plan,
              title: task.title,
              description: task.description,
              estimatedMinutes: task.estimatedMinutes,
              targetPath: task.targetPath,
              state,
              updatedAt: '2026-09-04T08:05:00.000Z',
              stage: { id: ids.stage, title: 'JavaScript foundations', position: 0 },
            },
          ],
        }).tasks,
      ).toHaveLength(1)

      expect(
        taskDetailResponseSchema.parse({
          ...task,
          stage: {
            id: ids.stage,
            title: 'JavaScript foundations',
            position: 0,
            plan: { id: ids.plan, status: 'ACTIVE' },
          },
          runs: [
            {
              id: ids.run,
              kind: 'NOTE_VERIFICATION',
              status: 'QUEUED',
              errorCode: null,
              queuedAt: '2026-09-04T08:06:00.000Z',
              startedAt: null,
              finishedAt: null,
            },
          ],
        }).runs,
      ).toHaveLength(1)
    },
  )

  it('exposes generated course sections without exposing exercise answers', () => {
    const response = taskDetailResponseSchema.parse({
      ...task,
      type: 'COURSE',
      description: 'Learn event loop ordering through a browser scenario.',
      suggestedSteps: [],
      targetPath: null,
      criteria: [],
      course: {
        status: 'READY',
        generationRunId: ids.run,
        generationQueuedAt: null,
        exercises: toPublicExerciseSet({
          multipleChoice: Array.from({ length: 4 }, (_, index) => ({
            id: `choice-${index}`,
            knowledgePointId: 'event-loop',
            prompt: `事件循环判断 ${index + 1}`,
            options: ['a', 'b', 'c', 'd'].map((id) => ({ id, text: `选项 ${id}` })),
            correctOptionId: 'a',
            explanation: '当前调用栈先执行完成。',
          })),
          followUp: {
            id: 'follow-up',
            knowledgePointIds: ['event-loop'],
            prompt: '解释当前任务与微任务的先后顺序。',
            rubric: ['说明当前任务先完成'],
            referenceAnswer: '当前任务先完成，随后清空微任务队列。',
          },
        }),
        sections: [
          {
            id: 'event-loop',
            title: '事件循环',
            explanation: '当前任务完成后，浏览器会继续处理已经排队的微任务。',
            scenario: '一次按钮点击同时修改状态并安排异步回调。',
            example: 'Promise.resolve().then(() => console.log("microtask"))',
            misconception: '零延迟定时器不等于立即执行。',
          },
        ],
        error: null,
      },
      stage: {
        id: ids.stage,
        title: 'JavaScript foundations',
        position: 0,
        plan: { id: ids.plan, status: 'ACTIVE' },
      },
      runs: [],
    })
    expect(response.course?.sections).toHaveLength(1)
    expect(response.course?.exercises?.multipleChoice).toHaveLength(4)
    expect(JSON.stringify(response.course?.exercises)).not.toContain('correctOptionId')
    expect(JSON.stringify(response.course?.exercises)).not.toContain('rubric')
    expect(JSON.stringify(response.course?.exercises)).not.toContain('referenceAnswer')
    expect(JSON.stringify(response)).not.toContain('当前任务先完成，随后清空微任务队列。')
  })
})
