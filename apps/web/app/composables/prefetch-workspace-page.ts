import { useNuxtApp } from '#imports'
import { entityIdSchema } from '@knowledgeops/contracts'
import type { QueryKey } from '@tanstack/vue-query'
import type { RouteLocationNormalized } from 'vue-router'
import { knowledgeOpsQueryKeys } from '../lib/query-keys'
import { useCourseApi } from './use-course-api'
import { readTaskDetail } from './use-course-query'
import { usePlanApi } from './use-plan-api'
import { useWorkspaceSessionEpoch } from './use-session-user'

// 仅在同一账号站内跳转时等待首份数据。已有内容直接展示，慢请求由页面继续订阅。
export function prefetchWorkspacePage(
  to: Pick<RouteLocationNormalized, 'path' | 'params' | 'query'>,
) {
  const { $queryClient } = useNuxtApp()

  function prefetch(queryKey: QueryKey, read: (signal: AbortSignal) => Promise<unknown>) {
    if ($queryClient.getQueryData(queryKey) !== undefined) return
    const pending = $queryClient.prefetchQuery({
      queryKey,
      queryFn: ({ signal }) => read(signal),
      retry: false,
    })
    return Promise.race([pending, new Promise<void>((resolve) => setTimeout(resolve, 400))])
  }

  if (to.path.startsWith('/app/tasks/')) {
    const id = entityIdSchema.safeParse(to.params.taskId)
    if (!id.success) return
    const api = useCourseApi()
    return prefetch(knowledgeOpsQueryKeys.task(id.data), (signal) =>
      readTaskDetail(api, id.data, signal),
    )
  }

  if (to.path !== '/app/plan' || to.query.run || to.query.goal || to.query.new) return
  const api = usePlanApi()
  if (!to.query.plan) {
    const key = knowledgeOpsQueryKeys.planCollection(useWorkspaceSessionEpoch().value)
    return prefetch(key, (signal) => api.getPlans(signal))
  }
  const id = entityIdSchema.safeParse(to.query.plan)
  if (!id.success) return
  return prefetch(knowledgeOpsQueryKeys.plan(id.data), (signal) => api.getPlan(id.data, signal))
}
