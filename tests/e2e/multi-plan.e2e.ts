import type { Page } from '@playwright/test'

import { test, expect } from './course-generation.fixture.js'

async function createAndConfirmPlan(page: Page, title: string) {
  await page.goto('/app/plan?new=1')
  await page.getByLabel('学习目标', { exact: true }).fill(title)
  await page.getByLabel('当前基础', { exact: true }).fill('熟悉 Vue 3 和 TypeScript。')
  await page
    .getByLabel('截止日期', { exact: true })
    .fill(new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10))
  await page.getByLabel('每周投入（分钟）', { exact: true }).fill('600')
  await page.getByRole('button', { name: '生成计划', exact: true }).click()
  const confirm = page.waitForResponse(
    (response) => response.url().endsWith('/confirm') && response.request().method() === 'POST',
  )
  await page.getByRole('button', { name: '确认并开始', exact: true }).click()
  expect((await confirm).status()).toBe(201)
  await expect(page.getByRole('heading', { name: '完整学习路线' })).toBeVisible()
}

test('取消计划后保留只读课程与历史记录，并在集合中归入历史计划', async ({
  page,
  courseFlow: f,
}) => {
  const title = '学习 Promise 组合与错误处理'
  await createAndConfirmPlan(page, title)
  const plan = await f.database.plan.findFirstOrThrow({
    where: { goal: { userId: f.userId, title } },
    include: { stages: { include: { tasks: { orderBy: { position: 'asc' } } } } },
  })
  const task = plan.stages[0]?.tasks[0]
  if (!task) throw new Error('Expected an initial course')
  await expect
    .poll(
      async () =>
        (await f.database.course.findUniqueOrThrow({ where: { taskId: task.id } })).status,
      { timeout: 20_000 },
    )
    .toBe('READY')

  await page.getByRole('button', { name: '取消计划', exact: true }).click()
  await expect(page.getByText('确定取消这份学习计划吗？', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '保留计划', exact: true }).click()
  await expect(page.getByRole('button', { name: '确认取消', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '取消计划', exact: true }).click()
  const archived = page.waitForResponse(
    (response) => response.url().endsWith('/archive') && response.request().method() === 'POST',
  )
  await page.getByRole('button', { name: '确认取消', exact: true }).click()
  expect((await archived).status()).toBe(201)
  await expect(page.getByText('历史计划 · 已取消', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '取消计划', exact: true })).toHaveCount(0)
  await expect
    .poll(async () => (await f.database.plan.findUniqueOrThrow({ where: { id: plan.id } })).status)
    .toBe('ARCHIVED')

  await page.goto(`/app/tasks/${task.id}`)
  await expect(
    page.getByText('这份学习计划已取消。课程与学习记录保留为只读，不能继续学习、提问或提交练习。'),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: '开始学习', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '就本节提问', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '发送问题', exact: true })).toHaveCount(0)
  await page.getByRole('tab', { name: '练习与验收', exact: true }).click()
  await expect(page.getByRole('button', { name: '提交练习', exact: true })).toHaveCount(0)
  await expect(page.getByText('该课程尚未开始，没有练习记录。', { exact: true })).toBeVisible()

  await page.goto('/app/plan')
  await expect(page.getByRole('heading', { name: '历史计划', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
  await page.getByRole('link', { name: '查看记录', exact: true }).click()
  await expect(page).toHaveURL((url) => url.searchParams.get('plan') === plan.id)
  await expect(page.getByText('历史计划 · 已取消', { exact: true })).toBeVisible()
})

test('同一用户可以创建并同时推进多个学习计划', async ({ page, courseFlow: f }) => {
  await createAndConfirmPlan(page, '学习浏览器事件循环')
  await createAndConfirmPlan(page, '学习 Vue 更新调度')

  await expect
    .poll(() => f.database.plan.count({ where: { goal: { userId: f.userId }, status: 'ACTIVE' } }))
    .toBe(2)
  const plans = await f.database.plan.findMany({
    where: { goal: { userId: f.userId } },
    include: { goal: true, stages: { include: { tasks: { orderBy: { position: 'asc' } } } } },
    orderBy: { createdAt: 'asc' },
  })
  expect(plans.map((plan) => plan.status)).toEqual(['ACTIVE', 'ACTIVE'])

  await page.goto('/app/plan')
  await expect(page.getByRole('heading', { name: '我的学习计划' })).toBeVisible()
  for (const plan of plans) {
    await expect(page.getByRole('heading', { name: plan.goal.title, exact: true })).toBeVisible()
  }

  for (const plan of plans) {
    const task = plan.stages[0]?.tasks[0]
    if (!task) throw new Error('Expected an initial course')
    await expect
      .poll(
        async () =>
          (await f.database.course.findUniqueOrThrow({ where: { taskId: task.id } })).status,
        { timeout: 20_000 },
      )
      .toBe('READY')
    await page.goto(`/app/tasks/${task.id}`)
    await page.getByRole('button', { name: '开始学习', exact: true }).click()
    await expect(page.getByLabel('任务状态：进行中', { exact: true })).toBeVisible()
    await expect
      .poll(async () => (await f.database.task.findUniqueOrThrow({ where: { id: task.id } })).state)
      .toBe('IN_PROGRESS')
  }

  await page.goto('/app/plan')
  await page
    .getByRole('article')
    .filter({ hasText: plans[0]!.goal.title })
    .getByRole('link', { name: '查看学习计划', exact: true })
    .click()
  await expect(page).toHaveURL((url) => url.searchParams.get('plan') === plans[0]!.id)
  await expect(page.getByRole('heading', { name: '完整学习路线' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: plans[0]!.goal.title, exact: true })).toBeVisible()
})
