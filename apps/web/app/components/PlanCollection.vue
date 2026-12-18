<script setup lang="ts">
import { computed } from 'vue'
import type { PlanCollectionResponse, PlanStatus, ResumableGoal } from '@knowledgeops/contracts'

const props = defineProps<{ collection: PlanCollectionResponse }>()
const currentPlans = computed(() =>
  props.collection.plans.filter((plan) => plan.status !== 'ARCHIVED'),
)
const archivedPlans = computed(() =>
  props.collection.plans.filter((plan) => plan.status === 'ARCHIVED'),
)

const statusLabels: Record<PlanStatus, string> = {
  DRAFT: '待确认',
  ACTIVE: '进行中',
  PAUSED: '已暂停',
  COMPLETED: '已完成',
  ARCHIVED: '已取消',
}

function resumeLink(item: ResumableGoal) {
  return {
    path: '/app/plan',
    query: item.run ? { goal: item.goal.id, run: item.run.id } : { goal: item.goal.id },
  }
}

function resumeLabel(item: ResumableGoal) {
  if (!item.run) return '继续生成'
  return ['FAILED', 'TIMED_OUT'].includes(item.run.status) ? '查看失败并重试' : '查看生成进度'
}
</script>

<template>
  <div>
    <section v-if="collection.resumableGoals.length" aria-labelledby="resumable-goals-title">
      <h2 id="resumable-goals-title" class="text-section-title font-medium">待继续的生成</h2>
      <div class="mt-4 grid gap-4 md:grid-cols-2">
        <article
          v-for="item in collection.resumableGoals"
          :key="item.goal.id"
          class="rounded-lg border border-hairline-strong bg-surface-soft p-5"
        >
          <p class="text-base text-muted">
            {{
              item.run?.status === 'QUEUED' || item.run?.status === 'RUNNING'
                ? '计划生成中'
                : item.run
                  ? '生成未完成'
                  : '目标已保存'
            }}
          </p>
          <h3 class="mt-2 break-words text-xl font-medium">{{ item.goal.title }}</h3>
          <p class="mt-3 text-base text-muted">
            截止 {{ item.goal.deadline }} · 每周 {{ item.goal.weeklyMinutes }} 分钟
          </p>
          <NuxtLink class="action-button mt-4" :to="resumeLink(item)">
            {{ resumeLabel(item) }}
          </NuxtLink>
        </article>
      </div>
    </section>

    <section aria-labelledby="current-plans-title">
      <h2 id="current-plans-title" class="sr-only">我的学习计划</h2>
      <div class="mt-4 grid gap-3 md:grid-cols-2 md:gap-5">
        <article
          v-for="plan in currentPlans"
          :key="plan.id"
          class="relative flex min-w-0 flex-col rounded-lg border border-hairline-strong bg-surface-soft p-4 transition-colors hover:border-muted md:p-6"
        >
          <div class="flex items-start justify-between gap-3">
            <h3
              :id="`plan-title-${plan.id}`"
              class="min-w-0 break-words text-lg font-medium md:text-xl"
            >
              {{ plan.goal.title }}
            </h3>
            <span class="shrink-0 pt-1 text-sm text-muted">{{ statusLabels[plan.status] }}</span>
          </div>
          <p class="mt-2 text-sm text-muted md:mt-3 md:text-base">
            截止 {{ plan.goal.deadline }} · 每周 {{ plan.goal.weeklyMinutes }} 分钟
          </p>
          <PlanProgress
            class="mt-2 md:mt-4"
            :completed="plan.completedTasks"
            :total="plan.totalTasks"
          />
          <div v-if="plan.currentTask" class="mt-3 border-t border-hairline pt-3 md:mt-4 md:pt-4">
            <p class="text-sm text-muted">当前任务</p>
            <p
              class="mt-1 flex items-center justify-between gap-3 break-words text-body md:text-lg"
            >
              <span class="min-w-0">{{ plan.currentTask.title }}</span>
              <span aria-hidden="true" class="shrink-0">→</span>
            </p>
            <div
              v-if="plan.status !== 'ACTIVE' || plan.currentTask.state !== 'IN_PROGRESS'"
              class="mt-2"
            >
              <TaskStateLabel :state="plan.currentTask.state" />
            </div>
          </div>
          <NuxtLink
            class="absolute inset-0 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-link"
            :aria-describedby="`plan-title-${plan.id}`"
            :to="{ path: '/app/plan', query: { plan: plan.id } }"
          >
            <span class="sr-only">
              {{ plan.status === 'DRAFT' ? '查看并确认' : '查看学习计划' }}
            </span>
          </NuxtLink>
        </article>
      </div>
    </section>

    <section v-if="archivedPlans.length" class="mt-8" aria-labelledby="archived-plans-title">
      <h2 id="archived-plans-title" class="text-section-title font-medium">历史计划</h2>
      <div class="mt-4 space-y-3">
        <article
          v-for="plan in archivedPlans"
          :key="plan.id"
          class="flex flex-wrap items-center justify-between gap-3 py-4"
        >
          <div class="min-w-0">
            <h3 class="break-words text-lg font-medium">{{ plan.goal.title }}</h3>
            <p class="mt-1 text-base text-muted">
              已取消 · 已完成 {{ plan.completedTasks }} / {{ plan.totalTasks }} 个任务
            </p>
          </div>
          <NuxtLink
            class="action-button shrink-0"
            :to="{ path: '/app/plan', query: { plan: plan.id } }"
          >
            查看记录
          </NuxtLink>
        </article>
      </div>
    </section>
  </div>
</template>
