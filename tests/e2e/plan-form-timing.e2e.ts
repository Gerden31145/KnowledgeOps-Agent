import { apiOrigin } from './environment.js'
import { expect, test } from './course-generation.fixture.js'

test('模型目录在输入后返回仍保留目标', async ({ page, courseFlow: f }) => {
  expect(f.userId).toBeTruthy()
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(`${apiOrigin}/plan-generation-models`, async (route) => {
    const response = await route.fetch()
    await gate
    await route.fulfill({ response })
  })
  const catalogRequest = page.waitForRequest(
    (request) => request.url() === `${apiOrigin}/plan-generation-models`,
  )
  await page.goto('/app/plan')
  await catalogRequest
  const filling = page.getByLabel('学习目标', { exact: true }).fill('学习浏览器事件循环与 Vue 更新')
  await page.waitForTimeout(5)
  release()
  await filling
  await page
    .getByLabel('当前基础', { exact: true })
    .fill('熟悉 Vue 3 和 TypeScript，希望结合浏览器情景理解调度。')
  await page
    .getByLabel('截止日期', { exact: true })
    .fill(new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10))
  await page.getByLabel('每周投入（分钟）', { exact: true }).fill('600')
  await expect(page.getByRole('radio', { name: /R16 合成模型/ })).toBeVisible()
  await expect(page.getByLabel('学习目标', { exact: true })).toHaveValue(
    '学习浏览器事件循环与 Vue 更新',
  )
})

test('会话和模型目录尚未完成时的输入不会被水合覆盖', async ({ page, courseFlow: f }) => {
  expect(f.userId).toBeTruthy()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(`${apiOrigin}/auth/session`, async (route) => {
    await gate
    await route.continue()
  })
  const sessionRequest = page.waitForRequest(
    (request) => request.url() === `${apiOrigin}/auth/session`,
  )
  await page.goto('/app/plan', { waitUntil: 'domcontentloaded' })
  await page.getByLabel('学习目标', { exact: true }).fill('学习浏览器事件循环与 Vue 更新')
  await sessionRequest
  release()
  await expect(page.getByRole('radio', { name: /R16 合成模型/ })).toBeVisible()
  await expect(page.getByLabel('学习目标', { exact: true })).toHaveValue(
    '学习浏览器事件循环与 Vue 更新',
  )
})
