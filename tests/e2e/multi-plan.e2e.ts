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
