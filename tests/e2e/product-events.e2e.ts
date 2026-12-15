import { randomUUID } from 'node:crypto'

import { validCourseLearningPackage } from '../../packages/agent-core/test/fixtures/course-generation.js'
import { apiOrigin } from './environment.js'
import { expect, test } from './two-users.fixture.js'

test('埋点请求失败不会阻塞访客草稿保存和登录跳转', async ({ users: { a } }) => {
  await a.context.clearCookies()
  await a.page.route(`${apiOrigin}/product-events`, (route) => route.abort())
  await a.page.goto('/app/plan')
  await expect(a.page.getByRole('heading', { name: '想学些什么？' })).toBeVisible()
  await a.page.getByLabel('学习目标', { exact: true }).fill('V02 浏览器失败兜底目标')
  await a.page.getByLabel('当前基础', { exact: true }).fill('V02 浏览器失败兜底基础')
  await a.page.getByRole('button', { name: '登录后生成', exact: true }).click()

  await expect(a.page).toHaveURL(/\/login\?next=/)
  expect(
    await a.page.evaluate(
      () => JSON.parse(sessionStorage.getItem('knowledgeops:goal-draft')!).form.title,
    ),
  ).toBe('V02 浏览器失败兜底目标')
})

test('课程正文真实渲染只记一次，刷新和跨账号不会制造学习事件', async ({
  users: { a, b, database },
}) => {
  const taskId = randomUUID()
  const runId = randomUUID()
  const stage = await database.stage.findFirstOrThrow({
    where: { planId: a.planId },
    orderBy: { position: 'asc' },
  })
  await database.task.create({
    data: {
      id: taskId,
      stageId: stage.id,
      title: 'V02 合成课程正文',
      description: 'V02 synthetic course description',
      position: 50,
      type: 'COURSE',
      state: 'READY',
      estimatedMinutes: 30,
      course: { create: { status: 'READY' } },
    },
  })
  await database.courseGenerationRun.create({
    data: {
      id: runId,
      course: { connect: { taskId } },
      status: 'SUCCEEDED',
      modelCatalogId: 'v02-fixture',
      modelProvider: 'fixture',
      modelName: 'fixture',
      promptVersion: 'v02-fixture',
      outputSchemaVersion: 'v02-fixture',
      deadlineAt: new Date(),
      finishedAt: new Date(),
    },
  })
  await database.courseVersion.create({
    data: {
      course: { connect: { taskId } },
      generationRun: { connect: { id: runId } },
      version: 1,
      content: { sections: validCourseLearningPackage.sections },
      exerciseSet: { create: { body: validCourseLearningPackage.exercises } },
    },
  })

  await a.page.goto(`/app/tasks/${taskId}`)
  await expect(a.page.getByRole('heading', { name: 'V02 合成课程正文' })).toBeVisible()
  await expect
    .poll(() =>
      database.productEvent.count({
        where: { eventName: 'course_content_viewed', userId: a.userId, taskId },
      }),
    )
    .toBe(1)
  const refreshedEvent = a.page.waitForResponse(
    (response) =>
      response.url() === `${apiOrigin}/product-events` &&
      response.request().postDataJSON().eventName === 'course_content_viewed',
  )
  await a.page.reload()
  await refreshedEvent
  await expect(a.page.getByRole('heading', { name: 'V02 合成课程正文' })).toBeVisible()
  await a.page.getByRole('tab', { name: '练习与验收' }).click()
  const returnedEvent = a.page.waitForResponse(
    (response) =>
      response.url() === `${apiOrigin}/product-events` &&
      response.request().postDataJSON().eventName === 'course_content_viewed',
  )
  await a.page.getByRole('tab', { name: '课程内容' }).click()
  await returnedEvent
  expect(
    await database.productEvent.count({
      where: { eventName: 'course_content_viewed', userId: a.userId, taskId },
    }),
  ).toBe(1)

  await b.page.goto(`/app/tasks/${taskId}`)
  await expect(b.page.getByRole('heading', { name: '任务读取失败' })).toBeVisible()
  expect(
    await database.productEvent.count({
      where: { eventName: 'course_content_viewed', userId: b.userId, taskId },
    }),
  ).toBe(0)
})
