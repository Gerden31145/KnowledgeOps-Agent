import type { CourseGenerationRequest } from '../../src/index.js'
import {
  COURSE_GENERATION_OUTPUT_SCHEMA_VERSION,
  COURSE_GENERATION_PROMPT_VERSION,
  type CourseLearningPackage,
} from '@knowledgeops/contracts'

export const validCourseGenerationRequest = {
  generationRunId: '8fb289a2-0376-43f2-bbb2-ff339257f673',
  model: {
    catalogId: 'openai-primary',
    provider: 'openai',
    modelName: 'test-model',
    promptVersion: COURSE_GENERATION_PROMPT_VERSION,
    outputSchemaVersion: COURSE_GENERATION_OUTPUT_SCHEMA_VERSION,
  },
  goal: {
    title: '准备前端实习面试',
    currentLevel: '熟悉 Vue 3，对浏览器调度缺少实际经验。',
  },
  course: {
    taskId: '6fb289a2-0376-43f2-bbb2-ff339257f673',
    title: '理解浏览器事件循环',
    description: '通过页面更新情景理解任务、微任务和渲染顺序。',
    estimatedMinutes: 60,
    knowledgePoints: [
      {
        id: 'event-loop',
        title: '事件循环',
        description: '理解任务、微任务与渲染之间的调度顺序。',
      },
    ],
  },
  review: [],
} as const satisfies CourseGenerationRequest

export const validCourseLearningPackage = {
  sections: [
    {
      id: 'task-basics',
      title: '任务与调用栈',
      explanation: '浏览器会通过 `call stack` 执行 JavaScript，当前任务完成后才继续处理后续工作。',
      scenario: '用户点击按钮后，同一个事件处理器需要更新状态并计算结果。',
      example:
        '先观察输出顺序：\n```javascript\nconsole.log("start");\nsetTimeout(() => console.log("later"), 0);\n```',
      misconception: 'setTimeout 的延迟为零不代表回调会立即插入当前调用栈。',
    },
    {
      id: 'microtask-order',
      title: '微任务的执行时机',
      explanation: '当前任务结束且调用栈清空后，浏览器会依次清空微任务队列，再进入后续调度。',
      scenario: 'Vue 批量更新希望把同一轮多次状态修改合并为一次 DOM 更新。',
      example:
        '```typescript\nconst update = Promise.resolve();\nvoid update.then(() => console.log("microtask"));\n```',
      misconception: '微任务并不是与 setTimeout 回调同属一个先进先出队列。',
    },
    {
      id: 'rendering-boundary',
      title: '渲染与下一次任务',
      explanation: '浏览器根据调度机会进行渲染，不能把每次微任务执行都理解成一次完整页面绘制。',
      scenario: '连续修改多个响应式字段时，用户只应看到最终稳定界面。',
      example: '修改状态后等待 nextTick，可以读取更新后的 DOM。',
      misconception: 'nextTick 保证的是 Vue 更新队列已刷新，不是保证屏幕已经完成绘制。',
    },
  ],
  exercises: {
    multipleChoice: ['one', 'two', 'three', 'four'].map((suffix, index) => ({
      id: `choice-${suffix}`,
      knowledgePointId: 'event-loop',
      prompt: `关于事件循环的场景判断 ${index + 1}`,
      options: [
        { id: 'a', text: '当前调用栈先执行完成' },
        { id: 'b', text: 'setTimeout 总是先执行' },
        { id: 'c', text: '每次微任务都必然绘制一次' },
        { id: 'd', text: 'Promise 会绕过队列' },
      ],
      correctOptionId: 'a',
      explanation: 'JavaScript 当前调用栈完成后才进入后续队列调度。',
    })),
    followUp: {
      id: 'follow-up',
      knowledgePointIds: ['event-loop'],
      prompt: '结合一次 Vue 状态更新，解释 nextTick 与 setTimeout 回调的先后依据。',
      rubric: ['说明当前任务先完成', '说明微任务队列清空时机', '区分 Vue DOM 更新与浏览器绘制'],
      referenceAnswer:
        '在同一次点击中，先修改 Vue 状态，再调用 nextTick 并注册定时器。当前任务执行完后，浏览器先清空微任务队列，Vue 刷新 DOM 后执行 nextTick 回调。setTimeout 回调要等后续任务才能执行。此时能读到更新后的 DOM，但浏览器未必已经绘制到屏幕上。',
    },
  },
} as const satisfies CourseLearningPackage

const { id, knowledgePointIds, prompt, rubric } = validCourseLearningPackage.exercises.followUp
export const legacyCourseLearningPackage = {
  sections: validCourseLearningPackage.sections,
  exercises: {
    multipleChoice: validCourseLearningPackage.exercises.multipleChoice,
    followUp: { id, knowledgePointIds, prompt, rubric },
  },
}

export const continuousCourse = {
  sections: validCourseLearningPackage.sections.map(({ id, title, explanation }, index) => ({
    id,
    title,
    blocks: [
      { type: 'text' as const, text: explanation },
      ...(index === 1
        ? [
            {
              type: 'code' as const,
              id: 'promise',
              language: 'javascript' as const,
              code: 'Promise.resolve().then(() => console.log("microtask"))',
            },
          ]
        : []),
    ],
  })),
  teachingSummary: {
    concepts: ['微任务'],
    progress: '点击后安排微任务，观察日志的顺序。',
    openProblem: '什么时候能看到 DOM 更新？',
    exampleBlockIds: ['promise'],
  },
  exercises: validCourseLearningPackage.exercises,
}

const { multipleChoice, followUp } = continuousCourse.exercises
export const compactCourse = {
  sections: continuousCourse.sections.map(({ title, blocks }) => ({
    title,
    blocks: blocks.map((block) =>
      block.type === 'code'
        ? { type: block.type, language: block.language, code: block.code, reuse: true }
        : block,
    ),
  })),
  teachingSummary: {
    concepts: continuousCourse.teachingSummary.concepts,
    progress: continuousCourse.teachingSummary.progress,
    openProblem: continuousCourse.teachingSummary.openProblem,
  },
  multipleChoice: multipleChoice.map(({ knowledgePointId, prompt, options, explanation }) => ({
    knowledgePointId,
    prompt,
    explanation,
    options: { A: options[0]!.text, B: options[1]!.text, C: options[2]!.text, D: options[3]!.text },
    correctAnswer: 'A',
  })),
  followUp: {
    knowledgePointIds: followUp.knowledgePointIds,
    prompt: followUp.prompt,
    rubric: followUp.rubric,
    referenceAnswer: followUp.referenceAnswer,
  },
}

export const assembledCourse = {
  sections: continuousCourse.sections.map(({ blocks, title }, i) => ({
    id: `section-${i + 1}`,
    title,
    blocks: blocks.map((block) => (block.type === 'code' ? { ...block, id: 'code-1' } : block)),
  })),
  teachingSummary: { ...continuousCourse.teachingSummary, exampleBlockIds: ['code-1'] },
  exercises: {
    multipleChoice: multipleChoice.map((item, i) => ({ ...item, id: `choice-${i + 1}` })),
    followUp,
  },
}
