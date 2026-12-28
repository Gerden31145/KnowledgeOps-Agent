// Feed this file to `node --input-type=module - seed|check [runId]` in the Worker image.
// No application source is mounted; imports resolve against the actual production bundle.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import {
  CONTINUOUS_COURSE_VERSIONS,
  COMPACT_COURSE_VERSIONS,
  SCENARIO_PLAN_VERSIONS,
  courseContextSnapshotSchema,
} from '@knowledgeops/agent-core'
import { createDatabaseClient } from '@knowledgeops/database'

const url = new URL(process.env.DATABASE_URL)
assert.equal(url.hostname, 'postgres', 'Only the isolated Compose database is allowed')
assert.equal(
  url.pathname,
  '/knowledgeops_cd01',
  'Refusing to use a development/production database',
)
assert.equal(url.username, 'cd01')
assert.equal(
  process.env.OPENAI_BASE_URL,
  'http://model:4100/v1',
  'Only the local model fixture is allowed',
)

const database = createDatabaseClient(url.toString())
try {
  const action = process.argv[2]
  if (action === 'seed') {
    const userId = randomUUID(),
      goalId = randomUUID(),
      runId = randomUUID()
    const now = new Date()
    await database.$transaction(async (tx) => {
      await tx.user.create({
        data: { id: userId, githubLogin: 'cd01-synthetic-user', timezone: 'UTC' },
      })
      await tx.learningGoal.create({
        data: {
          id: goalId,
          userId,
          title: 'Learn Docker application deployment',
          currentLevel: 'I understand Vue and want to learn Docker application deployment.',
          deadline: new Date(now.getTime() + 14 * 86_400_000),
          weeklyMinutes: 600,
        },
      })
      await tx.planGenerationRun.create({
        data: {
          id: runId,
          goalId,
          modelCatalogId: 'cd01-model',
          modelProvider: 'openai',
          modelName: 'cd01-fake',
          ...SCENARIO_PLAN_VERSIONS,
          queuedAt: now,
          deadlineAt: new Date(now.getTime() + 10 * 60_000),
        },
      })
      await tx.outboxEvent.create({
        data: {
          type: 'PLAN_GENERATION_REQUESTED',
          aggregateId: runId,
          deduplicationKey: `plan-generation-requested-${runId}`,
          payload: { generationRunId: runId },
        },
      })
    })
    console.log(JSON.stringify({ event: 'cd01-seeded', runId, goalId, userId }))
  } else if (action === 'course' || action === 'compact-course' || action === 'reviewed-course') {
    // Reuse a run started by the API, or create one for Worker-only smoke.
    const planRunId = process.argv[3]
    assert.match(planRunId ?? '', /^[a-f\d-]{36}$/i)
    const plan = await database.plan.findFirstOrThrow({
      where: { generationRunId: planRunId, goal: { user: { githubLogin: 'cd01-synthetic-user' } } },
      include: {
        goal: true,
        stages: {
          include: {
            tasks: {
              where: { prerequisites: { none: {} } },
              include: {
                course: {
                  include: {
                    scenario: true,
                    knowledge: { include: { knowledgePoint: true } },
                    generationRuns: true,
                  },
                },
              },
            },
          },
        },
      },
    })
    const stage = plan.stages[0]
    const task = stage.tasks[0]
    const course = task.course
    let runId = course.generationRuns[0]?.id
    if (action === 'reviewed-course')
      assert.ok(runId, 'Confirm the plan via the reviewed API first')
    if (!runId) {
      runId = randomUUID()
      const contextSnapshot = courseContextSnapshotSchema.parse({
        goal: { title: plan.goal.title, currentLevel: plan.goal.currentLevel },
        course: {
          taskId: task.id,
          title: task.title,
          description: task.description,
          estimatedMinutes: task.estimatedMinutes,
          knowledgePoints: course.knowledge.map(({ knowledgePoint: p }) => ({
            id: p.key,
            title: p.title,
            description: p.description,
          })),
        },
        context: {
          stage: stage.title,
          scenario: course.scenario.description,
          teachingPlan: course.teachingPlan,
          nextTitles: [],
          previous: [],
        },
      })
      await database.$transaction([
        database.plan.update({
          where: { id: plan.id, status: 'DRAFT' },
          data: { status: 'ACTIVE', confirmedAt: new Date() },
        }),
        database.task.update({
          where: { id: task.id },
          data: { state: 'READY', course: { update: { status: 'GENERATING' } } },
        }),
        database.courseGenerationRun.create({
          data: {
            id: runId,
            courseId: course.id,
            modelCatalogId: 'cd01-model',
            modelProvider: 'openai',
            modelName: 'cd01-fake',
            ...(action === 'compact-course' ? COMPACT_COURSE_VERSIONS : CONTINUOUS_COURSE_VERSIONS),
            contextSnapshot,
            deadlineAt: new Date(Date.now() + 120_000),
          },
        }),
        database.outboxEvent.create({
          data: {
            type: 'COURSE_GENERATION_REQUESTED',
            aggregateId: runId,
            deduplicationKey: `course-generation-requested-${runId}`,
            payload: { generationRunId: runId },
          },
        }),
      ])
    }
    const until = Date.now() + 30_000
    let run
    do {
      run = await database.courseGenerationRun.findUniqueOrThrow({
        where: { id: runId },
        include: { course: true, courseVersion: { include: { exerciseSet: true } } },
      })
      if (run.status !== 'QUEUED' && run.status !== 'RUNNING') break
      await setTimeout(500)
    } while (Date.now() < until)
    assert.equal(run.status, 'SUCCEEDED', run.errorCode ?? run.status)
    assert.equal(run.course.status, 'READY')
    if (action === 'reviewed-course') {
      assert.equal(run.contextSnapshot.reviewPolicy.review, 'course-review-v3')
      assert.equal(run.contextSnapshot.reviewPolicy.repair, 'course-repair-v2')
      const questions = run.courseVersion.exerciseSet.body.multipleChoice
      assert.deepEqual(
        questions.map((q) => q.id),
        ['choice-1', 'choice-2', 'choice-3', 'choice-4'],
      )
      assert.deepEqual(
        questions.map((q) => q.correctOptionId),
        ['a', 'a', 'b', 'a'],
      )
      assert.equal(run.modelAccounting.budget.maxCalls, 4)
      assert.deepEqual(
        run.modelAccounting.attempts.map((a) => a.node),
        ['DRAFT', 'REVIEW', 'REPAIR', 'RECHECK'],
      )
      assert.equal(run.modelAccounting.attempts[1].needsRepair, true)
      assert.equal(run.modelAccounting.attempts[3].needsRepair, false)
      assert.equal(run.modelAccounting.usage.totalTokens, 1200)
      assert.equal(run.modelAccounting.usageComplete, true)
      assert.deepEqual(
        questions.map((q) => q.prompt),
        [
          'What command builds an image from a Dockerfile?',
          'Synthetic question 2',
          'What command starts a new container from an image?',
          'Synthetic question 4',
        ],
      )
    } else {
      // The fixture deliberately enqueues a pre-Q01 Run with no budget or pricing.
      assert.equal(run.modelAccounting.budget.maxCalls, 1)
      assert.equal(run.modelAccounting.attempts.length, 1)
      assert.equal(run.modelAccounting.costMicrounits, null)
      assert.equal(run.modelAccounting.usageComplete, false)
    }
    const [draft] = run.modelAccounting.attempts
    assert.equal(draft.sequence, 1)
    assert.equal(draft.node, 'DRAFT')
    assert.equal(draft.errorCode, null)
    assert.ok(draft.finishedAt && draft.durationMs >= 0)
    assert.equal(draft.usage.totalTokens, 300)
    if (action === 'course') assert.deepEqual(run.modelAccounting.usage, draft.usage)
    assert.equal(run.courseVersion.content.sections.length, 3)
    assert.equal(run.courseVersion.teachingSummary.progress, 'Packaged the application.')
    if (action !== 'course') {
      assert.equal(run.promptVersion, COMPACT_COURSE_VERSIONS.promptVersion)
      assert.equal(run.outputSchemaVersion, COMPACT_COURSE_VERSIONS.outputSchemaVersion)
      assert.deepEqual(run.courseVersion.teachingSummary.exampleBlockIds, [
        'code-1',
        'code-2',
        'code-3',
        'code-4',
      ])
      assert.equal(run.courseVersion.exerciseSet.body.multipleChoice[0].correctOptionId, 'a')
    } else assert.deepEqual(run.courseVersion.teachingSummary.exampleBlockIds, ['build', 'run'])
    assert.equal(run.courseVersion.exerciseSet.body.multipleChoice.length, 4)
    console.log(
      JSON.stringify({
        event: 'cd01-course-verified',
        runId,
        courseVersionId: run.courseVersion.id,
      }),
    )
  } else if (action === 'check') {
    const runId = process.argv[3]
    assert.match(runId ?? '', /^[a-f\d-]{36}$/i, 'Pass the exact runId printed by seed')
    const until = Date.now() + 30_000
    let run
    do {
      run = await database.planGenerationRun.findFirst({
        where: { id: runId, goal: { user: { githubLogin: 'cd01-synthetic-user' } } },
        include: {
          plan: {
            include: {
              scenarios: true,
              stages: { include: { tasks: { include: { course: true } } } },
            },
          },
        },
      })
      assert.ok(run, 'The selected synthetic Run must exist')
      if (run.status !== 'QUEUED' && run.status !== 'RUNNING') break
      await setTimeout(500)
    } while (Date.now() < until)
    assert.equal(run.status, 'SUCCEEDED', `Run did not succeed: ${run.errorCode ?? run.status}`)
    assert.ok(run.plan)
    const tasks = run.plan.stages.flatMap((stage) => stage.tasks)
    assert.equal(tasks.length, 3)
    assert.equal(run.plan.scenarios.length, 1)
    const [scenario] = run.plan.scenarios
    assert.equal(scenario.key, 'deployment')
    for (const task of tasks) {
      assert.equal(task.course.scenarioId, scenario.id)
      assert.ok(task.course.teachingPlan.problem)
      assert.ok(!('scenario' in task.course.teachingPlan))
    }
    assert.equal(await database.plan.count({ where: { generationRunId: runId } }), 1)
    const outbox = await database.outboxEvent.findUnique({
      where: { deduplicationKey: `plan-generation-requested-${runId}` },
    })
    assert.ok(outbox?.dispatchedAt, 'The Outbox must have been dispatched')
    const model = await fetch('http://model:4100/health', {
      signal: AbortSignal.timeout(3000),
    }).then((r) => r.json())
    assert.ok(model.calls >= 1, 'The real Worker must have reached the model fixture')
    console.log(
      JSON.stringify({
        event: 'cd01-verified',
        runId,
        status: run.status,
        planId: run.plan.id,
        tasks: 3,
      }),
    )
  } else {
    throw new Error(
      'Usage: node --input-type=module - seed|check|course|reviewed-course [planRunId]',
    )
  }
} finally {
  await database.$disconnect()
}
