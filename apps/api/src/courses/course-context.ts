import {
  MAX_EXAMPLE_LENGTH,
  MAX_TOTAL_EXAMPLE_LENGTH,
  MAX_PREVIOUS_COURSES,
  storedTeachingSummarySchema,
  type CourseGenerationRequest,
} from '@knowledgeops/agent-core'
import { continuousCoursePackageSchema } from '@knowledgeops/contracts'
import type { Prisma } from '@knowledgeops/database'

type Previous = NonNullable<CourseGenerationRequest['context']>['previous']

function readExamples(content: unknown, exampleBlockIds: string[]) {
  const examples: Previous[number]['examples'] = []
  if (!exampleBlockIds.length) return examples
  const sections = continuousCoursePackageSchema.shape.sections.safeParse(
    (content as { sections?: unknown } | null)?.sections,
  )
  if (!sections.success) return examples
  const codes = sections.data
    .flatMap((section) => section.blocks)
    .filter((block) => block.type === 'code')
  for (const id of exampleBlockIds) {
    const matches = codes.filter((block) => block.id === id)
    const block = matches[0]
    if (!block || matches.length !== 1 || block.code.length > MAX_EXAMPLE_LENGTH) continue
    examples.push(block)
  }
  return examples
}

export async function readCourseRoute(
  tx: Prisma.TransactionClient,
  planId: string,
  taskId: string,
  scenarioId: string | null,
) {
  // At most eight tasks in a generated plan. Traverse IDs before fetching any lesson text.
  const tasks = await tx.task.findMany({
    where: { stage: { planId } },
    orderBy: [{ stage: { position: 'asc' } }, { position: 'asc' }],
    select: {
      id: true,
      title: true,
      prerequisites: { select: { prerequisiteTaskId: true } },
    },
  })
  const nextTitles = tasks
    .filter((task) => task.prerequisites.some((p) => p.prerequisiteTaskId === taskId))
    .slice(0, 2)
    .map((task) => task.title)
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const distance = new Map([[taskId, 0]])
  const queue = [taskId]
  for (const id of queue) {
    for (const { prerequisiteTaskId: parent } of byId.get(id)!.prerequisites) {
      if (!byId.has(parent) || distance.has(parent)) continue
      distance.set(parent, distance.get(id)! + 1)
      queue.push(parent)
    }
  }
  const previous: Previous = []
  if (queue.length === 1) return { nextTitles, previous }

  const courses = await tx.course.findMany({
    where: {
      taskId: { in: queue.slice(1) },
      status: 'READY',
      task: { stage: { planId }, state: 'PASSED' },
    },
    orderBy: [{ task: { stage: { position: 'asc' } } }, { task: { position: 'asc' } }],
    select: {
      id: true,
      taskId: true,
      scenarioId: true,
      versions: {
        orderBy: { version: 'desc' },
        take: 1,
        select: {
          id: true,
          teachingSummary: true,
          content: true,
          generationRun: { select: { status: true, courseId: true } },
        },
      },
    },
  })
  const sameScenario = (id: string | null) => scenarioId !== null && id === scenarioId
  courses.sort(
    (a, b) =>
      Number(sameScenario(b.scenarioId)) - Number(sameScenario(a.scenarioId)) ||
      distance.get(a.taskId)! - distance.get(b.taskId)!,
  )
  let remaining = MAX_TOTAL_EXAMPLE_LENGTH
  for (const course of courses) {
    const version = course.versions[0]
    if (
      !version ||
      version.generationRun.status !== 'SUCCEEDED' ||
      version.generationRun.courseId !== course.id
    )
      continue
    const summary = storedTeachingSummarySchema.safeParse(version.teachingSummary)
    if (!summary.success) continue
    // Share one budget across courses. Skip oversized blocks without truncating the source.
    const examples: Previous[number]['examples'] = []
    for (const block of readExamples(version.content, summary.data.exampleBlockIds)) {
      if (block.code.length > remaining) continue
      examples.push(block)
      remaining -= block.code.length
    }
    previous.push({
      courseVersionId: version.id,
      title: byId.get(course.taskId)!.title,
      sameScenario: sameScenario(course.scenarioId),
      summary: summary.data,
      examples,
    })
    if (previous.length === MAX_PREVIOUS_COURSES) break
  }
  return { nextTitles, previous }
}
