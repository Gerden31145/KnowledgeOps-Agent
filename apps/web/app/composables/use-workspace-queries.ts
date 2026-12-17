import { useQuery } from '@tanstack/vue-query'
import { computed, toValue, type MaybeRefOrGetter } from 'vue'
import { knowledgeOpsQueryKeys, WORKSPACE_PAGE_STALE_MS } from '../lib/query-keys'
import { TASK_DISCOVERY_POLL_MS } from '../lib/verification-polling'
import { usePlanApi } from './use-plan-api'
import { useWorkspaceSessionEpoch } from './use-session-user'

export function useModelCatalogQuery(enabled: MaybeRefOrGetter<boolean> = true) {
  const api = usePlanApi()

  return useQuery({
    queryKey: knowledgeOpsQueryKeys.modelCatalog(),
    enabled: computed(() => toValue(enabled)),
    queryFn: ({ signal }) => api.listModels(signal),
    staleTime: 5 * 60 * 1_000,
  })
}

export function usePlanCollectionQuery(enabled: MaybeRefOrGetter<boolean> = true) {
  const api = usePlanApi()
  const sessionEpoch = useWorkspaceSessionEpoch()

  return useQuery({
    queryKey: computed(() => knowledgeOpsQueryKeys.planCollection(sessionEpoch.value)),
    enabled: computed(() => toValue(enabled)),
    queryFn: ({ signal }) => api.getPlans(signal),
    staleTime: WORKSPACE_PAGE_STALE_MS,
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.resumableGoals.some(
        (item) => item.run?.status === 'QUEUED' || item.run?.status === 'RUNNING',
      )
        ? TASK_DISCOVERY_POLL_MS
        : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
  })
}

export function usePlanQuery(planId: MaybeRefOrGetter<string | null>) {
  const api = usePlanApi()

  return useQuery({
    queryKey: computed(() => knowledgeOpsQueryKeys.plan(toValue(planId) ?? 'disabled')),
    queryFn: ({ signal }) => {
      const id = toValue(planId)
      if (!id) throw new Error('planId is required while the plan query is enabled')
      return api.getPlan(id, signal)
    },
    enabled: computed(() => Boolean(toValue(planId))),
    staleTime: WORKSPACE_PAGE_STALE_MS,
    retry: false,
    refetchInterval: (query) => {
      if (query.state.error) return false
      return query.state.data?.stages.some((stage) =>
        stage.tasks.some((task) => task.course?.status === 'GENERATING'),
      )
        ? TASK_DISCOVERY_POLL_MS
        : false
    },
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
  })
}

export function useTodayTasksQuery() {
  const api = usePlanApi()

  return useQuery({
    queryKey: knowledgeOpsQueryKeys.todayTasks(),
    queryFn: ({ signal }) => api.getTodayTasks(signal),
  })
}
