// 让页面复用路由刚预取的数据，业务写入仍通过 invalidateQueries 立即刷新。
export const WORKSPACE_PAGE_STALE_MS = 1_000

export const knowledgeOpsQueryKeys = {
  all: ['knowledgeops'] as const,
  session: () => ['knowledgeops', 'session'] as const,
  workspaceEntry: (sessionEpoch: number) =>
    ['knowledgeops', 'workspace-entry', sessionEpoch] as const,
  modelCatalog: () => ['knowledgeops', 'plan-generation-models'] as const,
  generationRun: (generationRunId: string) =>
    ['knowledgeops', 'plan-generation-runs', generationRunId] as const,
  planCollection: (sessionEpoch: number) =>
    ['knowledgeops', 'plans', 'collection', sessionEpoch] as const,
  plan: (planId: string) => ['knowledgeops', 'plans', planId] as const,
  tasks: () => ['knowledgeops', 'tasks'] as const,
  todayTasks: () => ['knowledgeops', 'tasks', 'today'] as const,
  task: (taskId: string) => ['knowledgeops', 'tasks', taskId] as const,
}
