<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  CURRENT_TASK_STATES,
  type PlanDetailResponse,
  type PlanTaskSummary,
} from '@knowledgeops/contracts'
const props = defineProps<{ busy?: boolean; archiveBusy?: boolean; plan: PlanDetailResponse }>()
const emit = defineEmits<{ confirm: []; archive: [] }>()
const root = ref<HTMLElement | null>(null)
const confirmingArchive = ref(false)
const keepPlanButton = ref<HTMLButtonElement | null>(null)
async function requestArchive() {
  confirmingArchive.value = true
  await nextTick()
  keepPlanButton.value?.focus()
}
const mobile = ref(false)
let compactViewport: MediaQueryList | undefined
function updateViewport() {
  mobile.value = Boolean(compactViewport?.matches)
}
onMounted(() => {
  compactViewport = window.matchMedia('(width < 48rem)')
  updateViewport()
  compactViewport.addEventListener('change', updateViewport)
})
onUnmounted(() => compactViewport?.removeEventListener('change', updateViewport))
watch(
  () => props.plan.id,
  () => {
    confirmingArchive.value = false
  },
)
const entries = computed(() =>
  props.plan.stages.flatMap((stage) =>
    stage.tasks.map((task, index) => ({ task, stage, startsStage: index === 0 })),
  ),
)
const tasks = computed(() => entries.value.map(({ task }) => task))
const completed = computed(() => tasks.value.filter((task) => task.state === 'PASSED').length)
const currentTaskId = computed(() =>
  props.plan.status === 'ACTIVE'
    ? (tasks.value.find((task) => CURRENT_TASK_STATES.some((state) => state === task.state))?.id ??
      tasks.value.find((task) => task.state === 'READY')?.id ??
      null)
    : null,
)
const expandedTasks = ref(new Set<string>())
function isExpanded(task: PlanTaskSummary) {
  return (!mobile.value && task.id === currentTaskId.value) || expandedTasks.value.has(task.id)
}
function toggleDescription(task: PlanTaskSummary) {
  if (!mobile.value && task.id === currentTaskId.value) return
  if (expandedTasks.value.has(task.id)) expandedTasks.value.delete(task.id)
  else expandedTasks.value.add(task.id)
}
watch(
  () => props.plan.id,
  () => expandedTasks.value.clear(),
)

// 首次进入或推荐任务改变时定位；同一任务的轮询更新不重复滚动。
let scrolledTarget: string | null = null
watch(
  [root, () => props.plan.id, currentTaskId],
  async ([element, planId, taskId], _previous, onCleanup) => {
    if (!element || !taskId) return
    const target = `${planId}:${taskId}`
    if (scrolledTarget === target) return
    let cancelled = false
    let frame = 0
    onCleanup(() => {
      cancelled = true
      cancelAnimationFrame(frame)
    })
    await nextTick()
    if (cancelled) return
    frame = requestAnimationFrame(() => {
      const card = element.querySelector<HTMLElement>(`[id="plan-task-${taskId}"]`)
      if (cancelled || !card) return
      scrolledTarget = target
      if (mobile.value) {
        const bounds = card.getBoundingClientRect()
        if (bounds.top >= 0 && bounds.bottom <= window.innerHeight) return
      }
      card.scrollIntoView({
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
          ? 'instant'
          : 'smooth',
        block: mobile.value ? 'center' : 'start',
      })
    })
  },
  { flush: 'post' },
)
function taskLink(task: PlanTaskSummary) {
  return {
    path: '/app/tasks/' + task.id,
    query: ['NEEDS_EVIDENCE', 'NEEDS_REVISION', 'VERIFYING'].includes(task.state)
      ? { tab: 'feedback' }
      : {},
  }
}
function action(task: PlanTaskSummary) {
  if (props.plan.status === 'ARCHIVED') {
    return task.type === 'COURSE' ? '查看课程记录' : '查看任务记录'
  }
  if (task.type === 'COURSE' && task.state === 'READY') {
    if (task.course?.status === 'GENERATING') return '查看生成进度'
    if (task.course?.status === 'FAILED') return '处理生成失败'
    if (task.course?.status === 'READY') return '开始学习'
    return '准备课程'
  }
  switch (task.state) {
    case 'READY':
      return '查看任务'
    case 'NEEDS_EVIDENCE':
      return '查看反馈与追问'
    case 'NEEDS_REVISION':
      return '查看修改建议'
    case 'VERIFYING':
      return '查看验收进度'
    case 'IN_PROGRESS':
      return '继续学习'
    default:
      return '查看任务详情'
  }
}
</script>
<template>
  <section ref="root" aria-labelledby="plan-preview-title">
    <header class="border-hairline md:border-b md:pb-6">
      <p
        v-if="plan.status === 'DRAFT' || plan.status === 'ARCHIVED'"
        class="mb-3 text-sm text-muted md:text-base"
      >
        {{ plan.status === 'DRAFT' ? '计划预览 · 待确认' : '历史计划 · 已取消' }}
      </p>
      <h1
        id="plan-preview-title"
        class="break-words text-xl font-medium leading-snug md:text-workspace-title"
      >
        {{ plan.goal.title }}
      </h1>
      <p class="mt-2 text-sm text-muted md:mt-4 md:text-base md:text-body">
        截止 {{ plan.goal.deadline }} · 每周 {{ plan.goal.weeklyMinutes }} 分钟
        <span class="hidden md:inline">· 已完成 {{ completed }} / {{ tasks.length }} 个任务</span>
      </p>
      <PlanProgress class="mt-2 md:hidden" :completed="completed" :total="tasks.length" />
      <div v-if="plan.status === 'DRAFT'" class="mt-5">
        <p class="text-base text-muted">先查看各阶段的安排和验收标准，确认后即可开始学习。</p>
        <button
          class="action-button mt-4 border-ink max-md:text-sm"
          :disabled="busy"
          @click="$emit('confirm')"
        >
          {{ busy ? '确认中…' : '确认并开始' }}
        </button>
      </div>
      <p
        v-if="plan.status === 'ARCHIVED'"
        class="mt-5 border-l-2 border-hairline-strong pl-4 text-body"
      >
        这份计划已取消。课程、练习和学习记录仍可查看，但不能继续学习或提交新内容。
      </p>
      <div v-else class="md:mt-6 md:border-t md:border-hairline md:pt-5">
        <div
          id="plan-actions"
          popover="auto"
          class="absolute inset-auto top-30 right-4 m-0 border border-hairline-strong bg-surface-soft sm:right-6 md:hidden"
        >
          <button
            type="button"
            class="min-h-11 px-5 text-sm text-ink focus-visible:outline-2 focus-visible:outline-link"
            popovertarget="plan-actions"
            popovertargetaction="hide"
            @click="requestArchive"
          >
            取消计划
          </button>
        </div>
        <button
          v-if="!confirmingArchive"
          class="action-button text-muted max-md:hidden"
          type="button"
          @click="requestArchive"
        >
          取消计划
        </button>
        <div v-else class="max-md:mt-4" aria-label="确认取消学习计划" role="group">
          <p class="text-base font-medium text-ink">确定取消这份学习计划吗？</p>
          <p class="mt-2 max-w-2xl text-description text-body md:text-base">
            取消后不能恢复或继续学习，已保存的课程、练习和历史记录会保留为只读。
          </p>
          <div class="mt-4 flex flex-wrap gap-3">
            <button
              ref="keepPlanButton"
              class="action-button max-md:text-sm"
              type="button"
              :disabled="archiveBusy"
              @click="confirmingArchive = false"
            >
              保留计划
            </button>
            <button
              class="action-button border-warning text-warning max-md:text-sm"
              type="button"
              :disabled="archiveBusy"
              @click="emit('archive')"
            >
              {{ archiveBusy ? '正在取消…' : '确认取消' }}
            </button>
          </div>
        </div>
      </div>
    </header>
    <h2 class="mt-6 text-lg font-medium md:mt-8 md:text-section-title">
      <span class="hidden md:inline">完整</span>学习路线
    </h2>
    <p v-if="tasks.length && completed === tasks.length" class="mt-3 text-base text-body">
      全部任务已通过，可以展开任务回顾学习成果。
    </p>
    <ol class="mt-2">
      <li v-for="({ task, stage, startsStage }, index) in entries" :key="task.id">
        <div v-if="startsStage" class="relative py-3 md:py-5 md:pl-16">
          <span
            v-if="index > 0"
            aria-hidden="true"
            class="absolute inset-y-0 left-3 hidden border-l border-hairline-strong md:block"
          />
          <div class="flex flex-wrap items-baseline justify-between gap-2">
            <h3
              class="flex min-w-0 break-words text-base font-medium leading-snug md:block md:text-xl"
            >
              <span class="mr-2 text-muted md:mr-3">{{
                String(stage.position + 1).padStart(2, '0')
              }}</span>
              <span class="min-w-0">{{ stage.title }}</span>
            </h3>
            <span
              class="shrink-0 text-sm text-muted md:text-base"
              :class="{ 'max-md:hidden': stage.tasks.length === 1 }"
            >
              {{ stage.tasks.length }} 个任务
            </span>
          </div>
        </div>
        <div class="relative md:pl-16" :class="index < entries.length - 1 ? 'pb-3 md:pb-5' : ''">
          <span
            v-if="entries.length > 1"
            aria-hidden="true"
            class="absolute left-3 hidden border-l border-hairline-strong md:block"
            :class="[
              index === 0 ? 'top-8' : 'top-0',
              index === entries.length - 1 ? 'h-8' : 'bottom-0',
            ]"
          />
          <span
            aria-hidden="true"
            class="absolute top-8 left-0 hidden size-6 -translate-y-1/2 items-center justify-center rounded-full border bg-canvas md:flex"
            :class="
              task.state === 'PASSED' || task.id === currentTaskId ? 'border-ink' : 'border-muted'
            "
          >
            <svg
              v-if="task.state === 'PASSED'"
              class="size-4 text-ink"
              viewBox="0 0 20 20"
              fill="none"
            >
              <path
                d="m5 10 3 3 7-7"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </span>
          <article
            :id="`plan-task-${task.id}`"
            :aria-labelledby="`plan-task-title-${task.id}`"
            :aria-current="task.id === currentTaskId ? 'step' : undefined"
            class="scroll-mt-6 rounded-lg border p-4 transition-colors motion-reduce:transition-none md:p-6"
            :class="
              task.id === currentTaskId
                ? 'border-muted bg-surface-elevated'
                : 'border-hairline-strong bg-surface-soft'
            "
          >
            <div
              class="grid grid-cols-[1fr_auto] items-start gap-x-3 gap-y-1 md:flex md:flex-wrap md:justify-between"
            >
              <div class="contents min-w-0 flex-1 md:block">
                <p
                  v-if="task.id === currentTaskId"
                  class="text-status text-body md:mb-2 md:text-base"
                >
                  {{ task.state === 'READY' ? '接下来学习' : '当前任务' }}
                </p>
                <h4
                  :id="`plan-task-title-${task.id}`"
                  class="col-span-2 row-start-2 break-words text-base font-medium leading-snug md:text-xl"
                >
                  {{ task.title }}
                </h4>
              </div>
              <div class="col-start-2 row-start-1 flex shrink-0 items-center gap-2">
                <TaskStateLabel :state="task.state" />
                <button
                  v-if="task.id !== currentTaskId"
                  type="button"
                  class="hidden size-11 items-center justify-center rounded-full text-body hover:bg-surface-elevated hover:text-ink focus-visible:outline-2 focus-visible:outline-link md:flex"
                  :aria-label="`${isExpanded(task) ? '收起' : '展开'}${task.title}的描述`"
                  :aria-expanded="isExpanded(task)"
                  :aria-controls="`plan-task-description-${task.id}`"
                  @click="toggleDescription(task)"
                >
                  <svg
                    aria-hidden="true"
                    class="size-5 transition-transform motion-reduce:transition-none"
                    :class="isExpanded(task) ? 'rotate-90' : ''"
                    viewBox="0 0 20 20"
                    fill="none"
                  >
                    <path
                      d="m7 4 6 6-6 6"
                      stroke="currentColor"
                      stroke-width="1.5"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                </button>
              </div>
            </div>
            <p class="mt-1 text-sm text-muted md:mt-3 md:text-base">
              预计 {{ task.estimatedMinutes }} 分钟
              <span :class="{ 'max-md:hidden': !task.prerequisiteTaskIds.length }">
                · {{ task.prerequisiteTaskIds.length }} 项前置任务
              </span>
            </p>
            <p
              v-show="isExpanded(task)"
              :id="`plan-task-description-${task.id}`"
              class="mt-3 whitespace-pre-line break-words text-description text-body md:mt-4 md:text-reading"
            >
              {{ task.description }}
            </p>
            <p
              v-if="task.type === 'COURSE' && task.course?.status === 'GENERATING'"
              class="mt-3 text-base text-body"
            >
              {{
                plan.status === 'ARCHIVED'
                  ? '取消前已提交的课程生成可能仍会完成；已取消的计划不能开始学习。'
                  : '正在准备课程讲解与练习，刷新或稍后回来仍可继续。'
              }}
            </p>
            <p
              v-else-if="task.type === 'COURSE' && task.course?.status === 'FAILED'"
              class="mt-3 text-base text-warning"
            >
              {{
                plan.status === 'ARCHIVED'
                  ? '课程内容生成未完成；已取消的计划不能重试。'
                  : '课程内容生成失败，可进入课程重试；不会影响已保存的路线。'
              }}
            </p>
            <p v-if="task.state === 'VERIFYING'" class="mt-3 text-base text-body">
              正在验收你的提交，结果会自动更新。
            </p>
            <div
              class="mt-3 flex flex-wrap items-center justify-between gap-2 md:mt-5"
              :class="{ 'md:hidden': plan.status === 'DRAFT' }"
            >
              <button
                type="button"
                class="flex min-h-11 items-center gap-1 text-sm text-body focus-visible:outline-2 focus-visible:outline-link md:hidden"
                :aria-expanded="isExpanded(task)"
                :aria-controls="`plan-task-description-${task.id}`"
                @click="toggleDescription(task)"
              >
                {{ isExpanded(task) ? '收起详情' : '查看详情' }}
                <svg
                  aria-hidden="true"
                  class="size-4"
                  :class="{ 'rotate-180': isExpanded(task) }"
                  viewBox="0 0 20 20"
                  fill="none"
                >
                  <path d="m5 8 5 5 5-5" stroke="currentColor" stroke-width="1.5" />
                </svg>
              </button>
              <NuxtLink
                v-if="plan.status !== 'DRAFT'"
                :to="taskLink(task)"
                class="action-button max-md:px-3 max-md:text-sm"
                :class="task.id === currentTaskId ? 'border-ink' : ''"
                >{{ action(task) }}</NuxtLink
              >
            </div>
            <details v-if="plan.status === 'DRAFT' && task.type === 'MARKDOWN_NOTE'" class="mt-3">
              <summary
                class="min-h-11 cursor-pointer py-3 text-base text-link focus-visible:outline-2 focus-visible:outline-link"
              >
                查看步骤与验收标准
              </summary>
              <div class="grid gap-6 py-3 text-description sm:grid-cols-2 md:text-reading">
                <div>
                  <h5 class="font-medium">建议步骤</h5>
                  <ol class="mt-3 list-decimal space-y-2 pl-5 text-body">
                    <li v-for="step in task.suggestedSteps" :key="step">{{ step }}</li>
                  </ol>
                </div>
                <div>
                  <h5 class="font-medium">验收标准</h5>
                  <ul class="mt-3 space-y-3 text-body">
                    <li v-for="criterion in task.criteria" :key="criterion.id">
                      {{ criterion.description
                      }}<span class="ml-2 text-base text-muted">{{
                        criterion.required ? '必需' : '可选'
                      }}</span>
                    </li>
                  </ul>
                </div>
              </div>
            </details>
          </article>
        </div>
      </li>
    </ol>
  </section>
</template>
