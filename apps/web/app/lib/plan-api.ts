import {
  archivePlanResponseSchema,
  confirmPlanResponseSchema,
  learningGoalResponseSchema,
  planCollectionResponseSchema,
  planDetailResponseSchema,
  planGenerationAcceptedResponseSchema,
  planGenerationModelCatalogResponseSchema,
  planGenerationRunStatusResponseSchema,
  todayTasksResponseSchema,
  workspaceEntryResponseSchema,
  type ArchivePlanResponse,
  type ConfirmPlanResponse,
  type LearningGoalInput,
  type LearningGoalResponse,
  type PlanCollectionResponse,
  type PlanDetailResponse,
  type PlanGenerationAcceptedResponse,
  type PlanGenerationModelCatalogResponse,
  type PlanGenerationRunStatusResponse,
  type StartPlanGenerationInput,
  type TodayTasksResponse,
  type WorkspaceEntryResponse,
} from '@knowledgeops/contracts'
import { jsonRequest, request } from './knowledge-ops-api'

export interface PlanApi {
  getWorkspaceEntry(signal?: AbortSignal): Promise<WorkspaceEntryResponse>
  listModels(signal?: AbortSignal): Promise<PlanGenerationModelCatalogResponse>
  createLearningGoal(input: LearningGoalInput): Promise<LearningGoalResponse>
  startPlanGeneration(
    goalId: string,
    input: StartPlanGenerationInput,
  ): Promise<PlanGenerationAcceptedResponse>
  getPlanGenerationRun(
    generationRunId: string,
    signal?: AbortSignal,
  ): Promise<PlanGenerationRunStatusResponse>
  getPlans(signal?: AbortSignal): Promise<PlanCollectionResponse>
  getPlan(planId: string, signal?: AbortSignal): Promise<PlanDetailResponse>
  confirmPlan(planId: string): Promise<ConfirmPlanResponse>
  archivePlan(planId: string): Promise<ArchivePlanResponse>
  getTodayTasks(signal?: AbortSignal): Promise<TodayTasksResponse>
}

export function createPlanApi(baseUrl: string): PlanApi {
  return {
    getWorkspaceEntry: (signal) =>
      request(baseUrl, '/workspace/entry', workspaceEntryResponseSchema, { signal }),
    listModels: (signal) =>
      request(baseUrl, '/plan-generation-models', planGenerationModelCatalogResponseSchema, {
        signal,
      }),
    createLearningGoal: (input) =>
      request(baseUrl, '/learning-goals', learningGoalResponseSchema, jsonRequest('POST', input)),
    startPlanGeneration: (goalId, input) =>
      request(
        baseUrl,
        `/learning-goals/${encodeURIComponent(goalId)}/plan-generation-runs`,
        planGenerationAcceptedResponseSchema,
        jsonRequest('POST', input),
      ),
    getPlanGenerationRun: (generationRunId, signal) =>
      request(
        baseUrl,
        `/plan-generation-runs/${encodeURIComponent(generationRunId)}`,
        planGenerationRunStatusResponseSchema,
        { signal },
      ),
    getPlans: (signal) => request(baseUrl, '/plans', planCollectionResponseSchema, { signal }),
    getPlan: (planId, signal) =>
      request(baseUrl, `/plans/${encodeURIComponent(planId)}`, planDetailResponseSchema, {
        signal,
      }),
    confirmPlan: (planId) =>
      request(baseUrl, `/plans/${encodeURIComponent(planId)}/confirm`, confirmPlanResponseSchema, {
        method: 'POST',
      }),
    archivePlan: (planId) =>
      request(baseUrl, `/plans/${encodeURIComponent(planId)}/archive`, archivePlanResponseSchema, {
        method: 'POST',
      }),
    getTodayTasks: (signal) =>
      request(baseUrl, '/tasks/today', todayTasksResponseSchema, { signal }),
  }
}
