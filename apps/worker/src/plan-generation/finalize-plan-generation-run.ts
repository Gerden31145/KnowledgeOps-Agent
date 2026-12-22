import type { PlanGenerationOutput } from '@knowledgeops/agent-core'
import type { PlanGenerationRunState } from '@knowledgeops/contracts'
import { recordProductEvent, type DatabaseClient, type Prisma } from '@knowledgeops/database'
import { buildModelAccounting, type ModelAccounting } from '../model-accounting.js'
import { ensureRequiredFollowUpCriterion } from '../verification/ensure-required-follow-up-criterion.js'

export interface FinalizePlanGenerationRunCommand {
  candidate: PlanGenerationOutput
  expectedRunVersion: number
  finishedAt: Date
  generationRunId: string
  goalId: string
  accounting?: ModelAccounting
}

type generationRunQuery = {
  status: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'TIMED_OUT'
  version: number
}

export type FinalizePlanGenerationRunResult =
  | {
      status: 'FINALIZED'
      planId: string
    }
  | {
      status: 'SKIPPED'
      planId: string | null
      runStatus: PlanGenerationRunState
    }

export interface PlanGenerationSuccessFinalizer {
  execute(command: FinalizePlanGenerationRunCommand): Promise<FinalizePlanGenerationRunResult>
}

export const PLAN_GENERATION_SUCCESS_FINALIZER = Symbol('PLAN_GENERATION_SUCCESS_FINALIZER')

export class PlanGenerationSuccessFinalizerNotImplementedError extends Error {
  override readonly name = 'PlanGenerationSuccessFinalizerNotImplementedError'

  constructor() {
    super('Stage 2 core handwrite: atomic plan generation finalizer is not implemented yet')
  }
}

/**
 * The interface and black-box acceptance are prepared on day 08-10. The
 * transaction body remains the independent Stage 2 core handwrite task.
 */
export class FinalizePlanGenerationRun implements PlanGenerationSuccessFinalizer {
  constructor(
    private readonly database: DatabaseClient,
    private readonly appVersion = 'development',
  ) {}

  async execute(
    command: FinalizePlanGenerationRunCommand,
  ): Promise<FinalizePlanGenerationRunResult> {
    // 首先判断合法性
    const run = await this.database.planGenerationRun.findUnique({
      where: {
        id: command.generationRunId,
      },
    })

    if (!run) throw new Error('Run不存在')

    if (run.goalId !== command.goalId) throw new Error('goalID与run绑定不一致')

    if (
      run.deadlineAt <= command.finishedAt ||
      run.version !== command.expectedRunVersion ||
      run.status !== 'RUNNING'
    ) {
      const existedPlan = await this.database.plan.findUnique({
        where: {
          generationRunId: command.generationRunId,
        },
      })
      return {
        status: 'SKIPPED',
        planId: existedPlan ? existedPlan.id : null,
        runStatus: run ? run.status : 'FAILED',
      }
    }

    let isFinalized = false
    const finalizer = await this.database.$transaction(
      async (
        tx,
      ): Promise<{
        runStatus: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'TIMED_OUT'
        isFinalized: boolean
        planId: string | null
      }> => {
        const [CocurrentRun] = await tx.$queryRaw<generationRunQuery[]>`
        SELECT *
        FROM "plan_generation_runs"
        WHERE "id" = ${command.generationRunId}
        FOR UPDATE
        `

        if (!CocurrentRun) throw new Error('run状态不存在')

        const oldPlan = await tx.plan.findFirst({
          where: {
            goalId: command.goalId,
          },
          orderBy: {
            version: 'desc',
          },
        })

        // Run已过期
        if (CocurrentRun.version !== command.expectedRunVersion) {
          const currentPlan = await tx.plan.findUnique({
            where: {
              generationRunId: command.generationRunId,
            },
          })
          return {
            isFinalized,
            runStatus: CocurrentRun.status,
            planId: currentPlan ? currentPlan.id : null,
          }
        }

        const plan = await tx.plan.create({
          data: {
            goalId: command.goalId,
            generationRunId: command.generationRunId,
            version: oldPlan ? oldPlan.version + 1 : 1,
            status: 'DRAFT',
            confirmedAt: null,
          },
        })

        const taskMap = new Map<string, string>()
        const outlines = await saveScenariosAndResolveOutlines(tx, plan.id, command.candidate)
        for (const [index, stage] of command.candidate.stages.entries()) {
          const stageResult = await tx.stage.create({
            data: {
              planId: plan.id,
              title: stage.title,
              position: index,
            },
          })

          for (const [index, task] of stage.tasks.entries()) {
            const outline = outlines?.get(task.id)
            const taskResult = await tx.task.create({
              data: {
                stageId: stageResult.id,
                title: task.title,
                position: index,
                type: task.type,
                estimatedMinutes: task.estimatedMinutes,
                suggestedSteps: task.type === 'COURSE' ? [] : task.suggestedSteps,
                targetPath: task.type === 'COURSE' ? null : task.targetPath,
                state: 'BLOCKED',
                version: 0,
                description: task.description,
                ...(task.type === 'COURSE'
                  ? {
                      course: {
                        create: {
                          status: 'PENDING' as const,
                          ...outline,
                        },
                      },
                    }
                  : {}),
              },
            })
            taskMap.set(task.id, taskResult.id)

            if (task.type === 'COURSE') {
              for (const point of task.knowledgePoints) {
                const knowledgePoint = await tx.knowledgePoint.upsert({
                  where: { planId_key: { planId: plan.id, key: point.id } },
                  create: {
                    planId: plan.id,
                    key: point.id,
                    title: point.title,
                    description: point.description,
                  },
                  update: {},
                })
                await tx.courseKnowledgePoint.create({
                  data: {
                    course: { connect: { taskId: taskResult.id } },
                    knowledgePoint: { connect: { id: knowledgePoint.id } },
                    role: 'TEACH',
                  },
                })
              }
            } else {
              for (const [index, criteria] of task.acceptanceCriteria.entries()) {
                await tx.acceptanceCriterion.create({
                  data: {
                    taskId: taskResult.id,
                    type: criteria.type,
                    description: criteria.description,
                    required: criteria.required,
                    ...(criteria.config === null ? {} : { config: criteria.config }),
                    position: index,
                  },
                })
              }
              await ensureRequiredFollowUpCriterion(tx, taskResult.id)
            }
          }
        }

        for (const [, stage] of command.candidate.stages.entries()) {
          for (const [, task] of stage.tasks.entries()) {
            for (const [, dep] of task.dependsOnTaskIds.entries()) {
              const preId = taskMap.get(dep)
              const taskId = taskMap.get(task.id)
              if (!preId || !taskId) throw new Error('任务id映射错误')
              await tx.taskDependency.create({
                data: {
                  taskId,
                  prerequisiteTaskId: preId,
                },
              })
            }
          }
        }

        await tx.planGenerationRun.update({
          data: {
            status: 'SUCCEEDED',
            version: { increment: 1 },
            errorCode: null,
            errorMessage: null,
            finishedAt: command.finishedAt,
            appVersion: this.appVersion,
            modelAccounting: command.accounting ?? buildModelAccounting(null, null),
          },
          where: {
            id: command.generationRunId,
          },
        })
        const goal = await tx.learningGoal.findUniqueOrThrow({
          where: { id: command.goalId },
          select: { userId: true },
        })
        await recordProductEvent(tx, {
          eventName: 'plan_ready',
          userId: goal.userId,
          planId: plan.id,
          appVersion: this.appVersion,
          occurredAt: command.finishedAt,
          deduplicationKey: `plan-ready:${plan.id}`,
        })

        isFinalized = Boolean(plan)
        return {
          runStatus: CocurrentRun.status,
          isFinalized,
          planId: plan.id,
        }
      },
    )
    if (!isFinalized) {
      return {
        status: 'SKIPPED',
        planId: finalizer.planId,
        runStatus: finalizer.runStatus,
      }
    } else {
      return {
        status: 'FINALIZED',
        planId: finalizer.planId!,
      }
    }
  }
}

async function saveScenariosAndResolveOutlines(
  tx: Prisma.TransactionClient,
  planId: string,
  candidate: PlanGenerationOutput,
) {
  if (!('scenarios' in candidate)) return null
  // Only IDs created for this plan are eligible, even if another plan uses the same key.
  const saved = await tx.scenario.createManyAndReturn({
    data: candidate.scenarios.map(({ id, description }) => ({ planId, key: id, description })),
    select: { key: true, id: true },
  })
  const scenarioIds = new Map(saved.map(({ key, id }) => [key, id]))
  return new Map(
    candidate.stages.flatMap((stage) =>
      stage.tasks.map(({ id, teaching }) => {
        const { scenarioId: key, ...teachingPlan } = teaching
        const scenarioId = key === null ? null : scenarioIds.get(key)
        if (scenarioId === undefined) throw new Error('Missing plan scenario')
        return [id, { scenarioId, teachingPlan }] as const
      }),
    ),
  )
}
