import { execFile } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { Client } from 'pg'

import { validCourseLearningPackage } from '../../packages/agent-core/test/fixtures/course-generation.js'
import { linkAnalyticsIdentity, recordProductEvent } from '../../packages/database/dist/index.js'
import { hashToken, opaqueToken } from '../../apps/api/src/identity/auth-http.js'
import { queryFirstCohortReport } from '../../scripts/first-cohort/report.js'
import { expect, test } from './course-generation.fixture.js'
import { apiOrigin, databaseUrl, webOrigin } from './environment.js'

const execFileAsync = promisify(execFile)
const projectRoot = fileURLToPath(new URL('../../', import.meta.url))

test('V04 访客到首课通过的失败恢复、第二份计划隔离和四类真实 CSV', async ({
  page,
  courseFlow: f,
}, testInfo) => {
  test.setTimeout(120_000)
  const privateGoal = 'V04 私密目标：浏览器事件循环'
  const privateAnswer = 'V04 私密回答：微任务与渲染顺序'
  let anonymousId: string | undefined
  let rotatedAnonymousId: string | undefined
  const postgres = new Client({ connectionString: databaseUrl })
  await postgres.connect()
  try {
    await page.context().clearCookies()
    await page.goto('/app/plan')
    await expect(page.getByRole('heading', { name: '想学些什么？' })).toBeVisible()
    await page.getByLabel('学习目标', { exact: true }).fill(privateGoal)
    await page.getByLabel('当前基础', { exact: true }).fill('熟悉 Vue，希望理解事件循环。')
    await page.getByRole('button', { name: '登录后生成', exact: true }).click()
    await expect(page).toHaveURL(/\/login\?next=/)
    anonymousId = (await page.context().cookies()).find(
      (cookie) => cookie.name === 'knowledgeops_anonymous',
    )?.value
    expect(anonymousId).toMatch(/^[A-Za-z0-9_-]{43}$/)
    await expect
      .poll(() =>
        f.database.productEvent.count({
          where: { anonymousId: anonymousId!, eventName: 'goal_form_viewed' },
        }),
      )
      .toBe(1)

    await page.route('https://github.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: 'Synthetic GitHub stop' }),
    )
    await page.getByRole('link', { name: '继续使用 GitHub' }).click()
    await expect
      .poll(() =>
        f.database.productEvent.count({
          where: { anonymousId: anonymousId!, eventName: 'login_started' },
        }),
      )
      .toBe(1)
    const loginStarted = await f.database.productEvent.findFirstOrThrow({
      where: { anonymousId: anonymousId!, eventName: 'login_started' },
    })
    const attemptId = (loginStarted.attributes as { attemptId: string }).attemptId
    const token = opaqueToken()
    rotatedAnonymousId = opaqueToken()
    await f.database.$transaction(async (tx) => {
      await linkAnalyticsIdentity(tx, anonymousId!, f.userId)
      await tx.session.create({
        data: {
          tokenHash: hashToken(token),
          userId: f.userId,
          expiresAt: new Date(Date.now() + 60 * 60_000),
        },
      })
      await recordProductEvent(tx, {
        eventName: 'login_succeeded',
        anonymousId: anonymousId!,
        userId: f.userId,
        appVersion: 'v04-browser',
        deduplicationKey: `login-succeeded:${attemptId}`,
        attributes: { attemptId },
      })
    })
    await page.context().addCookies([
      {
        name: 'knowledgeops_session',
        value: token,
        url: webOrigin,
        httpOnly: true,
        sameSite: 'Lax',
      },
      {
        name: 'knowledgeops_anonymous',
        value: rotatedAnonymousId,
        url: webOrigin,
        httpOnly: true,
        sameSite: 'Lax',
      },
    ])

    await page.goto('/app/plan')
    await page
      .getByLabel('截止日期', { exact: true })
      .fill(new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10))
    await page.getByLabel('每周投入（分钟）', { exact: true }).fill('600')
    await page.getByRole('radio', { name: /R16 合成模型/ }).check()
    f.worker.state.failNextPlan = true
    await page.getByRole('button', { name: '生成计划', exact: true }).click()
    await expect(page.getByRole('heading', { name: '本次生成未完成' })).toBeVisible({
      timeout: 20_000,
    })
    expect(
      await f.database.planGenerationRun.findFirstOrThrow({
        where: { goal: { userId: f.userId } },
        orderBy: { queuedAt: 'desc' },
      }),
    ).toMatchObject({ status: 'FAILED', errorCode: 'MODEL_OUTPUT_INVALID' })
    await page.getByRole('button', { name: '重新生成', exact: true }).click()
    await expect(page.getByRole('button', { name: '确认并开始', exact: true })).toBeVisible({
      timeout: 20_000,
    })
    const firstPlan = await f.database.plan.findFirstOrThrow({
      where: { goal: { userId: f.userId } },
      orderBy: { createdAt: 'asc' },
      include: { stages: { include: { tasks: { orderBy: { position: 'asc' } } } } },
    })
    const firstTask = firstPlan.stages[0]!.tasks[0]!

    f.worker.state.failNextCourse = true
    await page.getByRole('button', { name: '确认并开始', exact: true }).click()
    await expect
      .poll(
        async () =>
          (await f.database.course.findUniqueOrThrow({ where: { taskId: firstTask.id } })).status,
        { timeout: 20_000 },
      )
      .toBe('FAILED')
    await page.getByRole('link', { name: '处理生成失败', exact: true }).click()
    await page.getByRole('button', { name: '重新生成课程', exact: true }).click()
    await expect
      .poll(
        async () =>
          (await f.database.course.findUniqueOrThrow({ where: { taskId: firstTask.id } })).status,
        { timeout: 20_000 },
      )
      .toBe('READY')
    await page.reload()
    await page.getByRole('button', { name: '开始学习', exact: true }).click()
    await expect(page.getByLabel('任务状态：进行中', { exact: true })).toBeVisible()

    async function answerExercises(correctCount: number) {
      for (const [
        index,
        question,
      ] of validCourseLearningPackage.exercises.multipleChoice.entries()) {
        const correct = question.options.find((option) => option.id === question.correctOptionId)!
        const incorrect = question.options.find((option) => option.id !== question.correctOptionId)!
        await page
          .getByRole('group', { name: `${index + 1}. ${question.prompt}`, exact: true })
          .getByRole('radio', {
            name: index < correctCount ? correct.text : incorrect.text,
            exact: true,
          })
          .check()
      }
      await page
        .getByLabel(validCourseLearningPackage.exercises.followUp.prompt, { exact: true })
        .fill(privateAnswer)
    }

    await page.getByRole('tab', { name: '练习与验收' }).click()
    await answerExercises(1)
    f.questionUpstream.state.failNext = true
    await page.getByRole('button', { name: '提交练习', exact: true }).click()
    await expect
      .poll(async () => {
        const submission = await f.database.courseExerciseSubmission.findFirst({
          where: { userId: f.userId },
          orderBy: { createdAt: 'desc' },
        })
        return submission?.status
      })
      .toBe('SUCCEEDED')
    await expect(page.getByText('选择题 1/4 · 尚需修订', { exact: true })).toBeVisible()
    await expect(page.getByText('开放追问：暂时无法生成点评。')).toBeVisible()

    await page.getByRole('button', { name: '重新作答', exact: true }).click()
    f.questionUpstream.state.exerciseOutcome = 'PASSED'
    await answerExercises(2)
    await page.getByRole('button', { name: '提交练习', exact: true }).click()
    await expect(page.getByText('选择题 2/4 · 尚需修订', { exact: true })).toBeVisible({
      timeout: 20_000,
    })
    await expect(page.getByText('开放追问：通过', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: '重新作答', exact: true }).click()
    f.questionUpstream.state.exerciseOutcome = 'FAILED'
    await answerExercises(3)
    await page.getByRole('button', { name: '提交练习', exact: true }).click()
    await expect(page.getByText('选择题 3/4 · 课程通过', { exact: true })).toBeVisible({
      timeout: 20_000,
    })
    await expect(page.getByText('开放追问：需要修正', { exact: true })).toBeVisible()
    await expect(page.getByText('补充当前任务、微任务与渲染的顺序。')).toBeVisible()
    await expect(page.getByText(privateAnswer, { exact: true })).toBeVisible()
    const reference = page.getByText(
      validCourseLearningPackage.exercises.followUp.referenceAnswer,
      { exact: true },
    )
    await expect(reference).toBeVisible()

    await page.reload()
    await expect(page.getByText('选择题 3/4 · 课程通过', { exact: true })).toBeVisible()
    await expect(page.getByText('回答缺少关键调度顺序。')).toBeVisible()
    await expect(reference).toBeVisible()
    const viewedEvent = page.waitForResponse(
      (response) =>
        response.url() === `${apiOrigin}/product-events` &&
        response.request().postDataJSON().eventName === 'course_content_viewed',
    )
    await page.getByRole('tab', { name: '课程内容', exact: true }).click()
    await viewedEvent
    expect(
      await f.database.productEvent.count({
        where: { userId: f.userId, taskId: firstTask.id, eventName: 'course_content_viewed' },
      }),
    ).toBe(1)

    await page.goto('/app/plan')
    await page.getByRole('link', { name: '新建学习计划', exact: true }).click()
    await page.getByLabel('学习目标', { exact: true }).fill('V04 第二份计划，不得补齐首份漏斗')
    await page.getByLabel('当前基础', { exact: true }).fill('第二份计划的合成基础。')
    await page
      .getByLabel('截止日期', { exact: true })
      .fill(new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10))
    await page.getByLabel('每周投入（分钟）', { exact: true }).fill('600')
    await page.getByRole('radio', { name: /R16 合成模型/ }).check()
    await page.getByRole('button', { name: '生成计划', exact: true }).click()
    await expect(page.getByRole('button', { name: '确认并开始', exact: true })).toBeVisible({
      timeout: 20_000,
    })
    expect(await f.database.plan.count({ where: { goal: { userId: f.userId } } })).toBe(2)

    const reportOptions = { userIds: [f.userId], from: null, to: null }
    const funnel = await queryFirstCohortReport(postgres, 'first_cohort_funnel', reportOptions)
    expect(funnel.find((row) => row.recordType === 'USER')).toMatchObject({
      userId: f.userId,
      planId: firstPlan.id,
      firstTaskId: firstTask.id,
      farthestStep: 'course_passed',
      dropoutClass: 'COMPLETED',
    })
    const generations = await queryFirstCohortReport(postgres, 'generation_failures', reportOptions)
    expect(
      generations.filter((row) => row.recordType === 'RUN' && row.status === 'FAILED'),
    ).toHaveLength(2)
    expect(
      generations.find((row) => row.recordType === 'SUMMARY' && row.runType === 'ALL'),
    ).toMatchObject({ sampleCount: '5', failedRunCount: '2' })
    const activity = await queryFirstCohortReport(postgres, 'learning_activity_days', reportOptions)
    expect(
      activity.some((row) => row.recordType === 'ACTIVITY' && row.planId === firstPlan.id),
    ).toBe(true)
    const usage = await queryFirstCohortReport(postgres, 'model_usage_daily', reportOptions)
    expect(usage.find((row) => row.operation === 'COURSE_EXERCISE')).toMatchObject({
      runCount: '3',
      successCount: '2',
      failureCount: '1',
      incompleteUsageCount: '3',
      costCompleteness: 'ESTIMATED_FROM_SNAPSHOTS_NOT_A_COMPLETE_INVOICE',
    })

    const outputDirectory = testInfo.outputPath('csv')
    await execFileAsync(
      process.execPath,
      [
        '--import',
        'tsx',
        'scripts/first-cohort-report.ts',
        '--report=all',
        `--users=${f.userId}`,
        `--output-dir=${outputDirectory}`,
      ],
      { cwd: projectRoot, env: { ...process.env, DATABASE_URL: databaseUrl } },
    )
    const files = await readdir(outputDirectory)
    expect(files).toHaveLength(4)
    const csv = await Promise.all(
      files.map(async (file) => readFile(resolve(outputDirectory, file), 'utf8')),
    )
    expect(csv.join('\n')).toContain(f.userId)
    expect(csv.join('\n')).toContain('MODEL_OUTPUT_INVALID')
    expect(csv.join('\n')).toContain('COURSE_EXERCISE')
    expect(csv.join('\n')).not.toContain(privateGoal)
    expect(csv.join('\n')).not.toContain(privateAnswer)
    const eventRows = await f.database.productEvent.findMany({
      where: {
        OR: [{ userId: f.userId }, { anonymousId: { in: [anonymousId!, rotatedAnonymousId!] } }],
      },
    })
    expect(JSON.stringify(eventRows)).not.toContain(privateGoal)
    expect(JSON.stringify(eventRows)).not.toContain(privateAnswer)
  } finally {
    await f.database.productEvent.deleteMany({
      where: {
        anonymousId: {
          in: [anonymousId, rotatedAnonymousId].filter((id): id is string => Boolean(id)),
        },
      },
    })
    await postgres.end()
  }
})
