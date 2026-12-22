import type { Page } from '@playwright/test'
import { CourseGenerationRepository } from '../../apps/api/src/courses/course-generation.repository.js'
import { PlanLifecycleRepository } from '../../apps/api/src/plans/plan-lifecycle.repository.js'
import { validPlanGenerationOutput } from '../../packages/agent-core/test/fixtures/plan-generation.js'
import { validCourseLearningPackage } from '../../packages/agent-core/test/fixtures/course-generation.js'
import { apiOrigin } from './environment.js'
import { test, expect } from './course-generation.fixture.js'

async function generateDraft(page: Page) {
  await page.goto('/app/plan')
  await expect(page.getByRole('link', { name: '仓库接入' })).toHaveCount(0)
  await expect(page.getByRole('radio', { name: /R16 合成模型/ })).toBeVisible()
  await page.getByLabel('学习目标', { exact: true }).fill('学习浏览器事件循环与 Vue 更新')
  await page
    .getByLabel('当前基础', { exact: true })
    .fill('熟悉 Vue 3 和 TypeScript，希望结合浏览器情景理解调度。')
  await page
    .getByLabel('截止日期', { exact: true })
    .fill(new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10))
  await page.getByLabel('每周投入（分钟）', { exact: true }).fill('600')
  await page.getByRole('radio', { name: /R16 合成模型/ }).check()
  await page.getByRole('button', { name: '生成计划', exact: true }).click()
  await expect(page.getByRole('button', { name: '确认并开始', exact: true })).toBeVisible()
  await expect(page.getByText('notes/', { exact: false })).toHaveCount(0)
}

async function answerChoices(page: Page, correctCount: number, mobile = false) {
  for (const [index, question] of validCourseLearningPackage.exercises.multipleChoice.entries()) {
    const correct = question.options.find((option) => option.id === question.correctOptionId)!
    const incorrect = question.options.find((option) => option.id !== question.correctOptionId)!
    await page
      .getByRole('group', { name: `${index + 1}. ${question.prompt}`, exact: true })
      .getByRole('radio', {
        name: index < correctCount ? correct.text : incorrect.text,
        exact: true,
      })
      .check()
    if (mobile) {
      const last = index === validCourseLearningPackage.exercises.multipleChoice.length - 1
      await page.getByRole('button', { name: last ? '继续 →' : '下一题 →', exact: true }).click()
    }
  }
}

test('M11 首课支持零提示、整节和代码选文答疑，通过练习后承接到下一课，归档后只读', async ({
  page,
  courseFlow: f,
}) => {
  await generateDraft(page)
  const plan = await f.database.plan.findFirstOrThrow({ where: { goal: { userId: f.userId } } })
  // 只为此计划开启 v5，保留共用 API 的旧版本默认值。课程继续走 Outbox 和 Worker。
  const lifecycle = new PlanLifecycleRepository(f.database, undefined, 300_000, 'test', [], true)
  const { readyTaskIds } = await lifecycle.confirmPlan(plan.id, f.userId)
  const taskId = readyTaskIds[0]!
  await expect
    .poll(async () => (await f.database.course.findUniqueOrThrow({ where: { taskId } })).status, {
      timeout: 20_000,
    })
    .toBe('READY')
  await page.goto(`/app/tasks/${taskId}`)
  const section = page.locator('#course-section-microtask-order')
  const code = section.locator('pre code')
  await expect(code).toHaveText('Promise.resolve().then(() => console.log("microtask"))')
  const selectedCode = await code.textContent()
  await expect(code).toHaveAttribute('data-highlighted', 'yes')
  await expect(page.getByText(/易错点：|^开发情景$|^示例$/)).toHaveCount(0)
  await expect(page.getByRole('button', { name: '就本节提问' })).toHaveCount(0)
  await page.getByRole('combobox', { name: '提问章节' }).selectOption('microtask-order')
  await expect(page.getByText('提问章节：微任务的执行时机')).toBeVisible()
  const input = page.getByLabel('你的问题', { exact: true })
  await input.fill('这节课讲了什么？')
  await input.press('Enter')
  await expect(page.getByText(f.questionUpstream.state.answer)).toBeVisible({ timeout: 15_000 })

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('button', { name: '展开章节目录' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await code.evaluate((element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    element.dispatchEvent(new Event('touchend', { bubbles: true }))
  })
  await expect(page.getByText('微任务的执行时机 · 选中原文')).toBeVisible()
  f.questionUpstream.state.answer = '这段代码注册了一个微任务。'
  await input.fill('这段代码为什么会排队？')
  await page.getByRole('button', { name: '发送问题' }).click()
  await expect(page.getByText(f.questionUpstream.state.answer)).toBeVisible({ timeout: 15_000 })
  const questions = await f.database.courseQuestion.findMany({ where: { userId: f.userId } })
  expect(questions.map((question) => question.selectedText).sort()).toEqual(
    ['微任务的执行时机', await code.textContent()].sort(),
  )
  // 共用 API 保持默认关闭新写入，仍要能读取 v5，并且在提交前隐藏答案。
  const response = await page.request.get(`${apiOrigin}/tasks/${taskId}`)
  expect(response.ok()).toBe(true)
  const detail = await response.json()
  expect(detail.course.exercises.multipleChoice).toHaveLength(4)
  expect(JSON.stringify(detail)).not.toMatch(
    /"(correctOptionId|referenceAnswer|rubric|explanation)":/,
  )
  const next = await f.database.task.findFirstOrThrow({
    where: {
      stage: { planId: plan.id },
      title: validPlanGenerationOutput.stages[0].tasks[1].title,
    },
  })
  expect(next.state).toBe('BLOCKED')
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.reload()
  await page.getByRole('button', { name: '开始学习', exact: true }).click()
  await expect(page.getByLabel('任务状态：进行中', { exact: true })).toBeVisible()
  await page.getByRole('tab', { name: '练习与验收', exact: true }).click()
  await answerChoices(page, 4)
  await page.getByRole('button', { name: '提交练习', exact: true }).click()
  await expect(page.getByText('选择题 4/4 · 课程通过', { exact: true })).toBeVisible({
    timeout: 15_000,
  })
  expect((await f.database.task.findUniqueOrThrow({ where: { id: next.id } })).state).toBe('READY')

  const first = await f.database.courseVersion.findFirstOrThrow({ where: { course: { taskId } } })
  const courses = new CourseGenerationRepository(f.database, 300_000, undefined, [], true)
  const { generationRunId } = await courses.request(next.id, f.userId)
  await expect
    .poll(
      async () =>
        (
          await f.database.courseGenerationRun.findUniqueOrThrow({
            where: { id: generationRunId },
          })
        ).status,
      { timeout: 20_000 },
    )
    .toBe('SUCCEEDED')
  expect(f.worker.courseRequests).toHaveLength(2)
  const second = f.worker.courseRequests[1]!
  expect(second.generationRunId).toBe(generationRunId)
  expect(second.context?.previous).toMatchObject([
    {
      courseVersionId: first.id,
      summary: first.teachingSummary,
      examples: [{ id: 'promise', code: selectedCode }],
    },
  ])
  expect(JSON.stringify(second.context)).not.toContain('exercises')

  await lifecycle.archivePlan(plan.id, f.userId)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/app/tasks/${taskId}`)
  await expect(code).toBeVisible()
  await page.getByRole('button', { name: '查看答疑记录' }).click()
  await expect(page.getByRole('combobox', { name: '提问章节' })).toHaveCount(0)
  await expect(page.getByText(f.questionUpstream.state.answer)).toBeVisible()
  await expect(input).toHaveCount(0)
})

test('课程路线 → 首课学习包 → 站内阅读与开始，全程不需要仓库', async ({ page, courseFlow: f }) => {
  await generateDraft(page)

  const plan = await f.database.plan.findFirstOrThrow({
    where: { goal: { userId: f.userId } },
    include: { stages: { include: { tasks: { orderBy: { position: 'asc' } } } } },
  })
  const [course, next] = plan.stages[0]!.tasks
  if (!course || !next) throw new Error('Expected generated courses')

  await page.getByRole('button', { name: '确认并开始', exact: true }).click()
  await expect
    .poll(
      async () =>
        (await f.database.course.findUniqueOrThrow({ where: { taskId: course.id } })).status,
      { timeout: 20_000 },
    )
    .toBe('READY')
  await expect(page.getByRole('link', { name: '开始学习', exact: true })).toBeVisible({
    timeout: 20_000,
  })
  await page.getByRole('link', { name: '开始学习', exact: true }).click()
  await expect(page).toHaveURL((url) => url.pathname === `/app/tasks/${course.id}`)
  await expect(
    page.getByRole('heading', { name: validPlanGenerationOutput.stages[0].tasks[0].title }),
  ).toBeVisible()
  await expect(page.getByRole('heading', { name: '任务与调用栈', exact: true })).toBeVisible()
  await expect(page.getByText('易错点：', { exact: false }).first()).toBeVisible()
  const codeBlocks = page.locator('figure')
  await expect(codeBlocks).toHaveCount(2)
  await expect(codeBlocks.first().locator('code')).toHaveText(
    'console.log("start");\nsetTimeout(() => console.log("later"), 0);',
  )
  await expect(
    codeBlocks.nth(1).locator('.hljs-keyword').filter({ hasText: 'const' }),
  ).toBeVisible()
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await codeBlocks.first().getByRole('button', { name: '复制代码', exact: true }).click()
  await expect(
    codeBlocks.first().getByRole('button', { name: '已复制', exact: true }),
  ).toBeVisible()
  const copiedCode = await page.evaluate(() => navigator.clipboard.readText())
  expect(copiedCode.replaceAll('\r\n', '\n')).toBe(
    'console.log("start");\nsetTimeout(() => console.log("later"), 0);',
  )
  await expect(
    codeBlocks.first().getByRole('button', { name: '复制代码', exact: true }),
  ).toBeVisible()
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async () => {
          throw new DOMException('Clipboard denied by fixture', 'NotAllowedError')
        },
      },
    })
  })
  await codeBlocks.first().getByRole('button', { name: '复制代码', exact: true }).click()
  await expect(page.getByText('无法访问剪贴板，请在代码区手动选择并复制。')).toBeVisible()
  await expect(page.getByText('修改状态后等待 nextTick，可以读取更新后的 DOM。')).toBeVisible()
  await expect(page.locator('figure')).toHaveCount(2)
  await expect(page.getByText('笔记提交位置', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '开始学习', exact: true }).click()
  await expect(page.getByLabel('任务状态：进行中', { exact: true })).toBeVisible()

  await page.setViewportSize({ width: 1920, height: 1080 })
  const tocToggle = page.getByRole('button', { name: '展开章节目录', exact: true })
  await expect(tocToggle).toHaveAttribute('aria-expanded', 'false')
  await tocToggle.click()
  const expandedToc = page.getByRole('button', { name: '收起章节目录', exact: true })
  const tocLink = page.getByRole('link', { name: '渲染与下一次任务', exact: true })
  await expect(tocLink).toBeVisible()
  const contentBounds = await page.locator('#course-panel-content').boundingBox()
  const tocBounds = await page.locator('#course-toc-sections').boundingBox()
  expect(contentBounds).not.toBeNull()
  expect(tocBounds).not.toBeNull()
  expect(tocBounds!.x + tocBounds!.width).toBeLessThanOrEqual(contentBounds!.x)
  await tocLink.click()
  await expect(expandedToc).toHaveAttribute('aria-expanded', 'true')
  await expect(expandedToc).toBeInViewport()
  await expect(
    page.getByRole('heading', { name: '渲染与下一次任务', exact: true }),
  ).toBeInViewport()
  await page.getByRole('button', { name: '返回页面顶部', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
  await expandedToc.click()
  await page.setViewportSize({ width: 1280, height: 720 })

  const questionInput = page.getByLabel('你的问题', { exact: true })
  const sectionPicker = page.getByRole('combobox', { name: '提问章节' })
  await questionInput.click()
  await expect(questionInput).toBeFocused()
  await expect(sectionPicker).toHaveValue('')
  await questionInput.fill('可以直接提问吗？')
  await sectionPicker.selectOption({ index: 1 })
  await sectionPicker.selectOption({ index: 0 })
  await expect(questionInput).toHaveValue('可以直接提问吗？')
  await expect(page.getByRole('button', { name: '发送问题', exact: true })).toBeEnabled()
  await questionInput.clear()

  const explanation = page
    .getByRole('heading', { name: '任务与调用栈', exact: true })
    .locator('..')
    .locator('p')
    .first()
  await explanation.evaluate((element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  })
  await expect(page.getByText('任务与调用栈 · 选中原文', { exact: true })).toBeVisible()
  const depthButton = page.getByRole('button', { name: /回答深度/ })
  await expect(depthButton).toContainText('情境理解')
  await depthButton.click()
  const depth = page.getByRole('slider', { name: '回答深度' })
  await expect(depth).toBeFocused()
  await depth.press('ArrowRight')
  await expect(depth).toHaveAttribute('aria-valuetext', '深入原理')
  await depth.press('Escape')
  await expect(depthButton).toBeFocused()
  await expect(depth).toBeHidden()
  await questionInput.fill('为什么这里不会阻塞下一次渲染？')
  const questionTab = page.getByRole('tab', { name: '提问', exact: true })
  const expand = page.getByRole('button', { name: '展开提问面板' })
  const shrink = page.getByRole('button', { name: '缩小提问面板' })
  await page.getByRole('heading', { name: '渲染与下一次任务', exact: true }).evaluate((heading) => {
    heading.scrollIntoView({ behavior: 'instant', block: 'center' })
  })
  const readingPosition = await page.evaluate(() => window.scrollY)
  expect(readingPosition).toBeGreaterThan(0)
  await expect
    .poll(() =>
      expand.evaluate((button) => {
        const tabs = document.querySelector('[role="tablist"]')!
        return button.getBoundingClientRect().top >= tabs.getBoundingClientRect().bottom
      }),
    )
    .toBe(true)
  await expand.click()
  await expect(questionTab).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#course-panel-content')).toBeHidden()
  await expect(page.locator('#course-panel-question textarea')).toHaveValue(
    '为什么这里不会阻塞下一次渲染？',
  )
  await shrink.click()
  await expect(expand).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(readingPosition)
  await expect(depthButton).toContainText('深入原理')
  await questionInput.focus()
  await questionInput.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await questionInput.press('Control+Enter')
  await page.keyboard.insertText('请举例说明。')
  await expect(questionInput).toHaveValue('为什么这里不会阻塞下一次渲染？\n请举例说明。')
  f.questionUpstream.state.failNext = true
  await questionInput.press('Enter')
  await expect(page.getByText('本次回答未完成，可以重新提问。', { exact: true })).toBeVisible({
    timeout: 15_000,
  })
  await expect(page.getByLabel('你的问题', { exact: true })).toHaveValue('')
  const plainAnswer = f.questionUpstream.state.answer
  f.questionUpstream.state.answer = [
    '**微任务会在当前调用栈清空后**、下一次渲染前执行。',
    '## 调度顺序',
    '- 先执行同步代码\n- 再处理 `Promise` 回调',
    '| 类型 | 顺序 |\n| --- | --- |\n| 同步代码 | 先 |\n| 微任务 | 后 |',
    '```js\nconst ready = Promise.resolve()\n```',
    '<img src=x onerror=alert(1)> [危险链接](javascript:alert(1))',
  ].join('\n\n')
  await sectionPicker.selectOption('')
  await sectionPicker.selectOption('task-basics')
  await page.getByLabel('你的问题', { exact: true }).fill('为什么这里不会阻塞下一次渲染？')
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
  await expect(page.getByText('微任务会在当前调用栈清空后', { exact: false })).toBeVisible({
    timeout: 15_000,
  })
  f.questionUpstream.state.answer = plainAnswer
  const history = page.getByRole('region', { name: '答疑记录' })
  await expect(history.locator('strong')).toHaveText('微任务会在当前调用栈清空后')
  await expect(history.getByRole('heading', { name: '调度顺序' })).toBeVisible()
  await expect(history.locator('li code')).toHaveText('Promise')
  await expect(history.getByRole('cell', { name: '同步代码' })).toBeVisible()
  await expect(history.locator('pre code.language-javascript')).toHaveText(
    'const ready = Promise.resolve()',
  )
  await expect(history.getByRole('button', { name: '复制代码' })).toBeVisible()
  await expect(history.locator('img, a')).toHaveCount(0)
  expect(f.questionUpstream.calls).toHaveLength(2)
  expect(f.questionUpstream.calls[1]?.maxTokens).toBe(2048)
  const modelRequest = JSON.parse(f.questionUpstream.calls[1]!.body) as {
    messages: { role: string; content: string }[]
  }
  const learnerContext = modelRequest.messages.find((message) => message.role === 'user')?.content
  expect(learnerContext).not.toContain('correctOptionId')
  expect(learnerContext).not.toContain('rubric')
  expect(learnerContext).not.toContain('exercises')

  await page.reload()
  await expect(
    page.getByText('为什么这里不会阻塞下一次渲染？', { exact: true }).first(),
  ).toBeVisible()
  await expect(page.getByText('微任务会在当前调用栈清空后', { exact: false })).toBeVisible()
  await expect(history.getByRole('table')).toBeVisible()
  expect(f.questionUpstream.calls).toHaveLength(2)

  const questionRequestIds: string[] = []
  let unreadableNextResponse = true
  await page.route(`**/tasks/${course.id}/course-questions`, async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    const input = route.request().postDataJSON() as { requestId: string }
    questionRequestIds.push(input.requestId)
    if (unreadableNextResponse) {
      unreadableNextResponse = false
      await route.fetch()
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
      return
    }
    await route.continue()
  })
  await sectionPicker.selectOption('task-basics')
  await page.getByLabel('你的问题', { exact: true }).fill('刷新后还能确认这次提问吗？')
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
  await expect(page.getByRole('button', { name: '重试回答', exact: true })).toBeVisible()
  await expect.poll(() => f.questionUpstream.calls.length).toBe(3)

  await page.reload()
  await expect(page.getByLabel('你的问题', { exact: true })).toHaveValue(
    '刷新后还能确认这次提问吗？',
  )
  await page.getByRole('button', { name: '发送问题', exact: true }).click()
  await expect(page.getByLabel('你的问题', { exact: true })).toHaveValue('')
  expect(questionRequestIds).toHaveLength(2)
  expect(questionRequestIds[1]).toBe(questionRequestIds[0])
  expect(f.questionUpstream.calls).toHaveLength(3)
  expect(
    await page.evaluate(
      ({ userId, taskId }) =>
        sessionStorage.getItem(`knowledgeops:course-question-command:v1:${userId}:${taskId}`),
      { userId: f.userId, taskId: course.id },
    ),
  ).toBeNull()

  const contentTab = page.getByRole('tab', { name: '课程内容', exact: true })
  await contentTab.focus()
  await contentTab.press('ArrowRight')
  const exerciseTab = page.getByRole('tab', { name: '练习与验收', exact: true })
  await expect(exerciseTab).toBeFocused()
  await expect(exerciseTab).toHaveAttribute('aria-selected', 'true')
  await expect(page).toHaveURL((url) => url.searchParams.get('tab') === 'exercise')
  const followUp = page.getByLabel(validCourseLearningPackage.exercises.followUp.prompt, {
    exact: true,
  })
  await expect(followUp).toHaveAccessibleDescription('开放追问（选做）')
  const reference = page.getByText(validCourseLearningPackage.exercises.followUp.referenceAnswer, {
    exact: true,
  })
  await expect(reference).toHaveCount(0)
  await page.getByRole('button', { name: '提交练习', exact: true }).click()
  await expect(page.getByText('请完成全部 4 道选择题。')).toBeVisible()
  await answerChoices(page, 2)
  await followUp.fill('Vue 更新在当前任务中排队，微任务清空后才进入后续 setTimeout 与渲染调度。')
  await exerciseTab.press('ArrowLeft')
  await expect(contentTab).toBeFocused()
  await expect(page.getByRole('heading', { name: '任务与调用栈', exact: true })).toBeVisible()
  await contentTab.press('End')
  await expect(questionTab).toBeFocused()
  await questionTab.press('ArrowLeft')
  await expect(exerciseTab).toBeFocused()
  await expect(
    page.getByLabel(validCourseLearningPackage.exercises.followUp.prompt, { exact: true }),
  ).toHaveValue('Vue 更新在当前任务中排队，微任务清空后才进入后续 setTimeout 与渲染调度。')
  f.questionUpstream.state.exerciseOutcome = 'FAILED'
  await page.getByRole('button', { name: '提交练习', exact: true }).click()
  await expect
    .poll(async () => {
      const submission = await f.database.courseExerciseSubmission.findFirst({
        where: { userId: f.userId },
        orderBy: { createdAt: 'desc' },
      })
      return { status: submission?.status ?? 'NOT_FOUND', errorCode: submission?.errorCode }
    })
    .toEqual({ status: 'SUCCEEDED', errorCode: null })
  await expect(page.getByText('选择题 2/4 · 尚需修订', { exact: true })).toBeVisible({
    timeout: 15_000,
  })
  await expect(page.getByText('开放追问：需要修正', { exact: true })).toBeVisible()
  await expect(reference).toHaveCount(0)
  expect(f.questionUpstream.calls.at(-1)?.body).not.toContain(
    validCourseLearningPackage.exercises.followUp.referenceAnswer,
  )
  expect(await f.database.task.findUniqueOrThrow({ where: { id: next.id } })).toMatchObject({
    state: 'BLOCKED',
  })

  await page.getByRole('button', { name: '重新作答', exact: true }).click()
  const callsBeforeSkip = f.questionUpstream.calls.length
  await page.setViewportSize({ width: 390, height: 844 })
  const navigation = page.getByRole('navigation', { name: '选择题跳转' })
  await navigation.evaluate((element) =>
    element.scrollIntoView({ block: 'center', behavior: 'instant' }),
  )
  // 从题干区域左滑，再右滑返回，验证切题手势不会选中答案。
  const touch = await page.context().newCDPSession(page)
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  try {
    for (const [from, to, number] of [
      [300, 100, 2],
      [100, 300, 1],
    ] as const) {
      const box = await navigation.boundingBox()
      const y = Math.round(box!.y + box!.height + 28)
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: from, y }],
      })
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: to, y }],
      })
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await expect(
        navigation.getByRole('button', { name: `第 ${number} 题，未答` }),
      ).toHaveAttribute('aria-current', 'step')
    }
  } finally {
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false })
    await touch.detach()
  }
  await navigation.getByRole('button', { name: '第 4 题，未答' }).click()
  await page.getByRole('button', { name: '继续 →', exact: true }).click()
  await expect(page.getByText('第 1、2、3、4 题未答，点击上方题号补答。')).toBeVisible()
  await navigation.getByRole('button', { name: '第 1 题，未答' }).click()
  await answerChoices(page, 4, true)
  await expect(page.getByRole('heading', { name: '答题确认' })).toBeVisible()
  await navigation.getByRole('button', { name: '第 4 题，已答' }).click()
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(1)
  await page.getByRole('button', { name: '继续 →', exact: true }).click()
  await expect(followUp).toHaveValue('')
  await followUp.focus()
  await followUp.press('Tab')
  const submitExercise = page.getByRole('button', { name: '提交练习', exact: true })
  await expect(submitExercise).toBeFocused()
  expect((await submitExercise.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await expect(page.getByText('开放追问（选做）', { exact: true })).toBeVisible()
  const skip = page.getByRole('checkbox', { name: '跳过本题', exact: true })
  await followUp.fill('这段草稿不应提交')
  await skip.focus()
  await skip.press('Space')
  await expect(followUp).toBeHidden()
  await skip.uncheck()
  await expect(followUp).toHaveValue('这段草稿不应提交')
  await skip.check()
  await expect(reference).toHaveCount(0)
  await page.route(
    '**/exercise-submissions/active',
    async (route) => {
      // 复现第一轮查询前已经批改完毕的情况。
      await expect
        .poll(
          async () => (await f.database.task.findUniqueOrThrow({ where: { id: course.id } })).state,
        )
        .toBe('PASSED')
      await route.continue()
    },
    { times: 1 },
  )
  // 刚提交时活动查询还没有缓存，首次读取短暂失败也要自动恢复。
  await page.route('**/exercise-submissions/active', (route) => route.abort(), { times: 1 })
  await submitExercise.click()
  await expect(page.getByText('选择题 4/4 · 课程通过', { exact: true })).toBeVisible({
    timeout: 15_000,
  })
  await expect(page.getByText('开放追问：已跳过。')).toBeVisible()
  await expect(reference).toBeVisible()
  await expect(page.getByText('这段草稿不应提交')).toHaveCount(0)
  expect(f.questionUpstream.calls).toHaveLength(callsBeforeSkip)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await expect
    .poll(async () => (await f.database.task.findUniqueOrThrow({ where: { id: next.id } })).state)
    .toBe('READY')
  await expect(page.getByRole('status').filter({ hasText: '当前课程已完成' })).toBeVisible()
  const completed = page.getByLabel('课程完成', { exact: true })
  await expect(completed.getByText('当前课程已完成', { exact: true })).toBeVisible()
  await expect(completed.getByRole('link', { name: '返回学习计划', exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByText('选择题 4/4 · 课程通过', { exact: true })).toBeVisible()
  await expect(page.getByText('开放追问：已跳过。')).toBeVisible()
  await expect(reference).toBeVisible()

  const saved = await f.database.course.findUniqueOrThrow({
    where: { taskId: course.id },
    include: { versions: { include: { exerciseSet: true } }, generationRuns: true },
  })
  expect(saved.status).toBe('READY')
  expect(saved.versions).toHaveLength(1)
  expect(saved.versions[0]!.exerciseSet).not.toBeNull()
  expect(f.worker.courseModelCalls).toBe(1)
  expect(await f.database.task.findUniqueOrThrow({ where: { id: next.id } })).toMatchObject({
    state: 'READY',
    type: 'COURSE',
  })

  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('tab', { name: '课程内容', exact: true }).click()
  await expect(page.getByRole('heading', { name: '渲染与下一次任务', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await page.getByRole('button', { name: '课程答疑', exact: true }).click()
  const backdrop = page.getByRole('button', { name: '关闭课程答疑', exact: true })
  await expect(backdrop).toBeVisible()
  await expect(page.getByText('微任务会在当前调用栈清空后', { exact: false }).last()).toBeVisible()
  await backdrop.click({ position: { x: 16, y: 16 } })
  await expect(page.getByRole('button', { name: '课程答疑', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '课程答疑', exact: true }).click()
  const drawer = page.getByRole('dialog', { name: '课程选文答疑' })
  // 入场期间抽屉仍在移动，等标题栏可稳定命中后再读取拖动起点。
  const drawerHeader = drawer.locator('header').first()
  await drawerHeader.hover()
  await depthButton.click()
  await expect(depth).toHaveValue('1')
  const slider = await depth.boundingBox()
  if (!slider) throw new Error('回答深度滑块未显示')
  const y = slider.y + slider.height / 2
  const sliderTouch = await page.context().newCDPSession(page)
  await sliderTouch.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  try {
    const gesture = async (...positions: number[]) => {
      for (const [index, position] of positions.entries()) {
        await sliderTouch.send('Input.dispatchTouchEvent', {
          type: index === 0 ? 'touchStart' : 'touchMove',
          touchPoints: [{ x: slider.x + slider.width * position, y }],
        })
      }
      await sliderTouch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    await gesture(0.5, 0.65, 0.8, 0.95)
    await expect(depth).toHaveAttribute('aria-valuetext', '深入原理')
    await gesture(0.05)
    await expect(depth).toHaveAttribute('aria-valuetext', '快速解惑')
    // 模拟触摸时焦点短暂落空，滑轨仍应允许从非滑块位置起拖。
    await depth.blur()
    await expect(depth).toBeVisible()
    await gesture(0.4, 0.65, 0.95)
    await expect(depth).toHaveAttribute('aria-valuetext', '深入原理')
    await gesture(0.95, 0.8, 0.5)
    await expect(depth).toHaveAttribute('aria-valuetext', '情境理解')
  } finally {
    await sliderTouch.detach()
  }
  await depth.focus()
  await drawer.getByText('结合本节开发情景与短示例', { exact: true }).click()
  await expect(depth).toBeVisible()
  await drawerHeader.click()
  await expect(depth).toBeHidden()
  const bounds = await drawerHeader.boundingBox()
  expect(bounds).not.toBeNull()
  await page.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + 10)
  await page.mouse.down()
  await page.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + 100, { steps: 6 })
  await page.mouse.up()
  await expect(page.getByRole('button', { name: '课程答疑', exact: true })).toBeVisible()

  expect(
    await f.database.knowledgeMastery.findFirstOrThrow({ where: { userId: f.userId } }),
  ).toMatchObject({ level: 'WEAK', score: 40, evidenceCount: 5 })
  await page.goto(`/app/tasks/${next.id}`)
  await page.getByRole('button', { name: '生成课程', exact: true }).click()
  await expect
    .poll(
      async () =>
        (await f.database.course.findUniqueOrThrow({ where: { taskId: next.id } })).status,
      { timeout: 20_000 },
    )
    .toBe('READY')
  const nextRun = await f.database.courseGenerationRun.findFirstOrThrow({
    where: { course: { taskId: next.id } },
    orderBy: { queuedAt: 'desc' },
  })
  expect(nextRun.profileSnapshot).toEqual([
    expect.objectContaining({
      key: 'event-loop',
      mastery: 'WEAK',
      misconceptionTags: expect.arrayContaining(['选择题概念辨析', '开放追问概念错误']),
    }),
  ])
  expect(f.worker.courseModelCalls).toBe(2)
})
