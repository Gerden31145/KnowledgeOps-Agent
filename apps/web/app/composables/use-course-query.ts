import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, toValue, type MaybeRefOrGetter } from 'vue'
import type { TaskDetailResponse } from '@knowledgeops/contracts'
import type { CourseApi } from '../lib/course-api'
import { knowledgeOpsQueryKeys, WORKSPACE_PAGE_STALE_MS } from '../lib/query-keys'
import { taskDiscoveryPollInterval } from '../lib/verification-polling'
import { useCourseApi } from './use-course-api'

export function useTaskQuery(taskId: MaybeRefOrGetter<string | null>) {
  const api = useCourseApi()
  const client = useQueryClient()

  return useQuery({
    queryKey: computed(() => knowledgeOpsQueryKeys.task(toValue(taskId) ?? 'disabled')),
    queryFn: async ({ signal }) => {
      const id = toValue(taskId)
      if (!id) throw new Error('taskId is required while the task query is enabled')
      const previous = client.getQueryData<TaskDetailResponse>(knowledgeOpsQueryKeys.task(id))
      const snapshot = await readTaskSnapshot(api, id, previous, signal)
      // 同版本的运行列表可以更新，但迟到的 Task 版本不能覆盖新状态。
      if (
        previous &&
        (snapshot.version < previous.version ||
          (snapshot.version === previous.version && snapshot.state !== previous.state) ||
          (previous.state === 'PASSED' && snapshot.state !== 'PASSED'))
      )
        return previous
      return snapshot
    },
    enabled: computed(() => Boolean(toValue(taskId))),
    staleTime: WORKSPACE_PAGE_STALE_MS,
    retry: false,
    refetchInterval: (current) =>
      taskDiscoveryPollInterval(current.state.data, current.state.error),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
  })
}

export async function readTaskDetail(api: CourseApi, taskId: string, signal: AbortSignal) {
  const task = await api.getTask(taskId, signal)
  if (task.id !== taskId) throw new Error('任务快照与当前任务不匹配。')
  return task
}

async function readTaskSnapshot(
  api: CourseApi,
  taskId: string,
  previous: TaskDetailResponse | undefined,
  signal: AbortSignal,
): Promise<TaskDetailResponse> {
  if (previous?.type !== 'COURSE') return readTaskDetail(api, taskId, signal)
  const summary = await api.getTaskSummary(taskId, signal)
  if (summary.id !== taskId) throw new Error('任务摘要与当前任务不匹配。')
  const currentCourse = summary.course
  const previousCourse = previous.course
  if (!currentCourse && !previousCourse) return { ...summary, course: null }
  if (
    currentCourse &&
    previousCourse &&
    currentCourse.generationRunId === previousCourse.generationRunId &&
    (currentCourse.status !== 'READY' ||
      (previousCourse.status === 'READY' &&
        previousCourse.sections !== null &&
        previousCourse.exercises !== null))
  ) {
    return {
      ...summary,
      course: {
        ...currentCourse,
        sections: previousCourse.sections,
        exercises: previousCourse.exercises,
      },
    }
  }
  return readTaskDetail(api, taskId, signal)
}
