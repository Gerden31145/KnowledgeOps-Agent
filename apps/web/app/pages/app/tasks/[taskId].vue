<script setup lang="ts">
import {
  courseReadingBlocks,
  isCourseSelection,
  type AskCourseQuestionInput,
  type CourseSection,
} from '@knowledgeops/contracts'
import { useMutation, useQueryClient } from '@tanstack/vue-query'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { definePageMeta, useHead, useRoute, useRouter } from '#imports'

import { useGlobalMessage } from '../../../composables/use-global-message'
import { useCourseApi } from '../../../composables/use-course-api'
import { useTaskQuery } from '../../../composables/use-course-query'
import { knowledgeOpsQueryKeys } from '../../../lib/query-keys'
import { isTransientReadError } from '../../../lib/verification-polling'
import { currentProductEventDevice } from '../../../lib/product-events'
import { useProductEvents } from '../../../composables/use-product-events'

definePageMeta({ layout: 'workspace' })
useHead({ title: '任务详情 · KnowledgeOps Agent' })

const route = useRoute()
const api = useCourseApi()
const productEvents = useProductEvents()
const router = useRouter()
const taskId = computed(() => {
  const value = route.params.taskId
  return typeof value === 'string' ? value : null
})
const task = useTaskQuery(taskId)
const readOnly = computed(() => task.data.value?.stage.plan.status === 'ARCHIVED')
const planReturn = computed(() => ({
  path: '/app/plan',
  query: task.data.value ? { plan: task.data.value.stage.plan.id } : {},
}))
const courseTabs = [
  { id: 'content', label: '课程内容' },
  { id: 'exercise', label: '练习与验收' },
  { id: 'question', label: '提问' },
] as const
type CourseTab = (typeof courseTabs)[number]['id']
const courseTab = computed<CourseTab>(
  () => courseTabs.find((item) => item.id === route.query.tab)?.id ?? 'content',
)
const questionExpanded = computed(() => courseTab.value === 'question')
const questionPanelTarget = ref<HTMLElement | null>(null)
type ReadingTab = Exclude<CourseTab, 'question'>
let returnTab: ReadingTab = 'content'
let scrollPositions: Partial<Record<ReadingTab, number>> = {}

// 在 v-show 隐藏长正文前保存位置，否则浏览器会先把滚动距离截短。
watch([courseTab, questionPanelTarget], async ([next, target], [previous, previousTarget]) => {
  if (!target || (!previousTarget && next !== 'question')) return
  if (previousTarget && previous !== 'question') {
    scrollPositions[previous] = window.scrollY
    returnTab = previous
  }
  questionPanelOpen.value = false
  await nextTick()
  if (courseTab.value !== next) return
  if (next === 'question') {
    // 深读时正文收起会把视口截到页脚，先让解除吸顶的标题留在原位。
    const header = courseHeader.value
    if (header && header.getBoundingClientRect().top < 0) {
      header.scrollIntoView({ behavior: 'instant', block: 'start' })
    }
    if (document.activeElement?.id !== 'course-tab-question') scrollToQuestion()
    return
  }
  const panel = document.getElementById(`course-panel-${next}`)
  if (!panel) return
  const top = window.scrollY + panel.getBoundingClientRect().top - courseHeaderHeight.value - 16
  window.scrollTo({ top: scrollPositions[next] ?? top, behavior: 'instant' })
})
watch(
  () => [task.data.value?.id, task.data.value?.course?.sections, courseTab.value] as const,
  async ([id, sections, tab]) => {
    if (!import.meta.client || !id || !sections?.length || tab !== 'content') return
    await nextTick()
    if (task.data.value?.id === id && courseTab.value === 'content') {
      void productEvents.courseContentViewed(id, currentProductEventDevice())
    }
  },
  { flush: 'post', immediate: true },
)
async function selectCourseTab(value: CourseTab, keyboardNavigation = false) {
  // 方向键在页签间移动时保留焦点，按 Enter 或点击才进入对话。
  if (keyboardNavigation) {
    document.getElementById(`course-tab-${value}`)?.focus({ preventScroll: true })
    if (courseTab.value === value) return
  }
  if (value === 'question' && questionExpanded.value) {
    scrollToQuestion()
    return
  }
  await router.replace({ query: { ...route.query, tab: value }, hash: '' })
  await nextTick()
  if (keyboardNavigation) return
  if (value === 'question') {
    if (document.activeElement?.id === 'course-tab-question') scrollToQuestion()
    return
  }
  document.getElementById(`course-tab-${value}`)?.focus({ preventScroll: true })
}
async function courseTabKey(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const index = courseTabs.findIndex(
    (item) => `course-tab-${item.id}` === (event.currentTarget as HTMLElement).id,
  )
  const nextIndex =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? courseTabs.length - 1
        : (index + (event.key === 'ArrowRight' ? 1 : -1) + courseTabs.length) % courseTabs.length
  await selectCourseTab(courseTabs[nextIndex]!.id, true)
}

const courseHeader = ref<HTMLElement | null>(null)
const courseTabList = ref<HTMLElement | null>(null)
const courseHeaderHeight = ref(0)
const readingColumns = ref<HTMLElement | null>(null)
const desktopQuestionPanel = ref(false)
watch(
  [courseHeader, courseTabList, readingColumns],
  ([element, tabs, columns], _previous, onCleanup) => {
    if (!element || !import.meta.client) return
    const updateHeight = () => {
      // 小屏标题随页面滚动，外层使用 display: contents，只有页签占用吸顶高度。
      courseHeaderHeight.value = element.offsetHeight || tabs?.offsetHeight || 0
      updateReadingViewport()
    }
    updateHeight()
    const observer = new ResizeObserver(updateHeight)
    observer.observe(element)
    if (tabs) observer.observe(tabs)
    if (columns) observer.observe(columns)
    onCleanup(() => observer.disconnect())
  },
  { immediate: true, flush: 'post' },
)
function scrollBehavior() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
}
function scrollToQuestion() {
  const panel = questionPanelTarget.value
  panel?.focus({ preventScroll: true })
  panel?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' })
}
function scrollToTop() {
  window.scrollTo({ top: 0, behavior: scrollBehavior() })
}
const showBackToTop = ref(false)
function updateReadingViewport() {
  showBackToTop.value = window.scrollY > window.innerHeight / 2
  const columns = readingColumns.value
  if (!columns || !desktopQuestionPanel.value || courseTab.value !== 'content') return
  // 页脚进入视口时缩短侧栏，避免其顶部被吸顶页签遮住。外层网格保留最小高度，避免短课随侧栏一起收缩。
  const bottom = Math.min(window.innerHeight, columns.getBoundingClientRect().bottom)
  columns.style.setProperty('--course-question-bottom', `${bottom}px`)
}

const queryClient = useQueryClient()
watch(taskId, () => {
  scrollPositions = {}
  returnTab = 'content'
  questionSection.value = null
  questionSelection.value = ''
  questionPanelOpen.value = false
  selectionError.value = ''
})
const startError = ref<string | null>(null)

const courseGeneration = useMutation({
  mutationFn: async () => {
    if (!taskId.value) throw new Error('Task ID is missing')
    const retryOfRunId = task.data.value?.course?.generationRunId
    return api.requestCourseGeneration(taskId.value, {
      ...(task.data.value?.course?.status === 'FAILED' && retryOfRunId ? { retryOfRunId } : {}),
    })
  },
  onSuccess: async () => {
    if (taskId.value)
      await queryClient.invalidateQueries({ queryKey: knowledgeOpsQueryKeys.task(taskId.value) })
  },
})

const start = useMutation({
  mutationFn: async (path: string | null) => {
    if (!taskId.value) throw new Error('Task ID is missing')
    return api.startTask(taskId.value, path ? { targetPath: path } : {})
  },
  onSuccess: async (started) => {
    const planId = task.data.value?.stage.plan.id
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: knowledgeOpsQueryKeys.task(started.taskId) }),
      queryClient.invalidateQueries({ queryKey: knowledgeOpsQueryKeys.todayTasks() }),
      ...(planId
        ? [queryClient.invalidateQueries({ queryKey: knowledgeOpsQueryKeys.plan(planId) })]
        : []),
    ])
  },
})

async function startCourse() {
  startError.value = null
  try {
    await start.mutateAsync(null)
  } catch (error: unknown) {
    startError.value = error instanceof Error ? error.message : '课程启动失败。'
  }
}

async function prepareCourse() {
  startError.value = null
  try {
    await courseGeneration.mutateAsync()
  } catch (error: unknown) {
    startError.value = error instanceof Error ? error.message : '课程生成请求失败。'
  }
}

const questionSection = ref<CourseSection | null>(null)
const questionSelection = ref('')
const questionPanelOpen = ref(false)
const selectionError = ref('')
let questionMedia: MediaQueryList | null = null
function updateQuestionMedia() {
  desktopQuestionPanel.value = questionMedia?.matches ?? false
}
onMounted(() => {
  questionMedia = window.matchMedia('(min-width: 1024px)')
  updateQuestionMedia()
  updateReadingViewport()
  window.addEventListener('scroll', updateReadingViewport, { passive: true })
  window.addEventListener('resize', updateReadingViewport)
  questionMedia.addEventListener('change', updateQuestionMedia)
})
onBeforeUnmount(() => {
  window.removeEventListener('scroll', updateReadingViewport)
  window.removeEventListener('resize', updateReadingViewport)
  questionMedia?.removeEventListener('change', updateQuestionMedia)
})
const questionPanelVisible = computed(
  () =>
    questionExpanded.value ||
    (courseTab.value === 'content' && (desktopQuestionPanel.value || questionPanelOpen.value)),
)

function askAboutSection(section: CourseSection | null) {
  questionSection.value = section
  questionSelection.value = section?.title ?? ''
  selectionError.value = ''
  questionPanelOpen.value = !questionExpanded.value
}

function restoreCourseQuestion(input: AskCourseQuestionInput) {
  const section = task.data.value?.course?.sections?.find((item) => item.id === input.sectionId)
  if (input.sectionId && !section) return
  questionSection.value = section ?? null
  questionSelection.value = input.selectedText
  questionPanelOpen.value = courseTab.value === 'content'
}

const { showMessage } = useGlobalMessage()
async function exerciseSettled() {
  const planId = task.data.value?.stage.plan.id
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: knowledgeOpsQueryKeys.task(taskId.value ?? '') }),
    queryClient.invalidateQueries({ queryKey: knowledgeOpsQueryKeys.todayTasks() }),
    ...(planId
      ? [queryClient.invalidateQueries({ queryKey: knowledgeOpsQueryKeys.plan(planId) })]
      : []),
  ])
  if (task.data.value?.state === 'PASSED') showMessage('当前课程已完成')
}

function captureCourseSelection(
  section: CourseSection,
  event: MouseEvent | KeyboardEvent | TouchEvent,
) {
  const selection = window.getSelection()
  const container = event.currentTarget as HTMLElement
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  if (!container.contains(range.commonAncestorContainer)) return
  const selectedText = selection.toString().trim()
  if (selectedText.length < 2) return
  if (selectedText.length > 2_000) {
    selectionError.value = '一次最多选择 2000 个字符，请缩小选文范围。'
    return
  }
  if (!isCourseSelection(section, selectedText)) {
    selectionError.value = '请在同一节正文内选择原文，避开复制按钮等操作区。'
    return
  }
  questionSection.value = section
  questionSelection.value = selectedText
  selectionError.value = ''
  questionPanelOpen.value = true
}
</script>

<template>
  <div>
    <PlanBackLink :to="planReturn" />

    <AsyncStatePanel
      v-if="task.isPaused.value && !task.data.value"
      class="mt-8"
      title="网络离线，任务同步已暂停"
      description="恢复网络后会重新读取任务及运行记录。"
      tone="warning"
    />
    <AsyncStatePanel
      v-else-if="task.isPending.value"
      class="mt-8"
      title="正在读取任务"
      description="任务状态与验收信息来自服务端。"
    />

    <AsyncStatePanel
      v-else-if="
        task.isError.value && (!task.data.value || !isTransientReadError(task.error.value))
      "
      class="mt-8"
      title="任务读取失败"
      :description="task.error.value?.message ?? '请检查网络后重试。'"
      tone="warning"
    >
      <template #actions>
        <button
          class="min-h-11 rounded-full border border-ink px-8 font-mono text-sm tracking-label uppercase"
          type="button"
          @click="task.refetch()"
        >
          重新读取
        </button>
      </template>
    </AsyncStatePanel>

    <article v-else-if="task.data.value" class="text-base leading-7 md:text-reading">
      <p
        v-if="readOnly"
        class="mb-5 border-l-2 border-hairline-strong pl-4 text-base text-body"
        role="status"
      >
        这份学习计划已取消。课程与学习记录保留为只读，不能继续学习、提问或提交练习。
      </p>
      <p
        v-if="task.isPaused.value || task.isError.value"
        class="mb-5 border-l-2 border-warning pl-4 text-base text-body"
        role="status"
      >
        暂时无法更新任务，当前显示上次读取的内容。联网后会继续同步。
      </p>
      <div
        ref="courseHeader"
        class="max-lg:contents"
        :class="
          !questionExpanded &&
          task.data.value.type === 'COURSE' &&
          task.data.value.course?.status === 'READY'
            ? 'lg:sticky lg:top-0 lg:z-20 lg:bg-canvas'
            : ''
        "
      >
        <header
          class="flex items-end justify-between gap-3 pt-2 pb-3 lg:flex-wrap lg:items-start lg:gap-4 lg:py-4"
        >
          <div class="min-w-0 break-words">
            <p class="text-sm text-muted md:text-base">{{ task.data.value.stage.title }}</p>
            <h1 class="mt-2 break-words text-xl font-medium leading-snug md:text-workspace-title">
              {{ task.data.value.title }}
            </h1>
          </div>
          <div class="flex shrink-0 items-center gap-3">
            <TaskStateLabel :state="task.data.value.state" />
            <button
              v-if="task.data.value.type === 'COURSE' && task.data.value.course?.status === 'READY'"
              class="action-button min-w-11 px-3 max-lg:fixed max-lg:right-5 max-lg:bottom-19 max-lg:z-30 max-lg:bg-surface-elevated"
              :class="{ 'max-lg:hidden': !showBackToTop || questionExpanded || questionPanelOpen }"
              type="button"
              aria-label="返回页面顶部"
              title="返回页面顶部"
              @click="scrollToTop"
            >
              <svg
                class="size-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
                aria-hidden="true"
              >
                <path d="m6 15 6-6 6 6" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
          </div>
        </header>
        <div
          v-if="task.data.value.type === 'COURSE' && task.data.value.course?.status === 'READY'"
          ref="courseTabList"
          class="flex border-b border-hairline max-lg:sticky max-lg:top-0 max-lg:z-20 max-lg:bg-canvas lg:gap-2 lg:pb-3"
          role="tablist"
          aria-label="课程内容、练习与提问"
        >
          <button
            v-for="item in courseTabs"
            :id="`course-tab-${item.id}`"
            :key="item.id"
            class="min-h-11 cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-link max-lg:-mb-px max-lg:flex-1 max-lg:border-b-2 max-lg:border-transparent max-lg:text-sm max-lg:text-muted max-lg:aria-selected:border-ink max-lg:aria-selected:text-ink lg:action-button lg:aria-selected:border-ink lg:aria-selected:bg-surface-elevated"
            type="button"
            role="tab"
            :aria-selected="courseTab === item.id"
            :aria-controls="`course-panel-${item.id}`"
            :tabindex="courseTab === item.id ? 0 : -1"
            @click="selectCourseTab(item.id)"
            @keydown="courseTabKey"
          >
            {{ item.label }}
          </button>
        </div>
      </div>
      <template v-if="task.data.value.type === 'COURSE'">
        <section
          v-show="!questionExpanded || !task.data.value.course?.sections"
          class="my-6 border border-hairline-strong bg-surface-soft p-5"
          aria-label="课程准备状态"
        >
          <p class="text-body">{{ task.data.value.description }}</p>
          <AsyncStatePanel
            v-if="task.data.value.course?.status === 'GENERATING' && !readOnly"
            class="mt-5"
            loading
            title="生成中"
            description="课程讲解和练习会一起保存，完成后即可开始学习。"
          >
            <GenerationProgress
              label="课程正在生成，具体进度暂不可知"
              :queued-at="task.data.value.course.generationQueuedAt"
            />
          </AsyncStatePanel>
          <div v-else-if="task.data.value.course?.status !== 'READY'" class="mt-5">
            <p class="text-body">
              {{
                readOnly
                  ? '课程尚未准备好，已取消的计划不能生成或重试课程。'
                  : task.data.value.course?.status === 'FAILED'
                    ? '本次课程生成未完成，可以重试。'
                    : '开始学习前，先生成完整课程与练习。'
              }}
            </p>
            <button
              v-if="!readOnly"
              class="action-button mt-4 border-ink"
              :disabled="courseGeneration.isPending.value"
              @click="prepareCourse"
            >
              {{
                courseGeneration.isPending.value
                  ? '正在提交…'
                  : task.data.value.course?.status === 'FAILED'
                    ? '重新生成课程'
                    : '生成课程'
              }}
            </button>
          </div>
          <p v-if="startError" class="mt-3 text-warning" role="alert">{{ startError }}</p>
        </section>
        <template v-if="task.data.value.course?.status === 'READY'">
          <div
            v-if="task.data.value.state === 'READY' && !readOnly && !questionExpanded"
            class="my-6"
          >
            <button
              class="action-button border-ink"
              :disabled="start.isPending.value"
              @click="startCourse"
            >
              {{ start.isPending.value ? '启动中…' : '开始学习' }}
            </button>
          </div>
          <div v-if="task.data.value.course.sections">
            <div
              v-show="questionExpanded"
              id="course-panel-question"
              ref="questionPanelTarget"
              role="tabpanel"
              aria-labelledby="course-tab-question"
              tabindex="0"
              class="mx-auto mt-4 max-w-[53rem] focus-visible:outline-2 focus-visible:outline-link max-lg:scroll-mt-11"
              @keydown.esc.self="selectCourseTab(returnTab)"
            />
            <div
              v-show="courseTab === 'content'"
              id="course-panel-content"
              role="tabpanel"
              aria-labelledby="course-tab-content"
              tabindex="0"
              class="mt-6 focus-visible:outline-2 focus-visible:outline-link"
            >
              <p class="mb-5 text-base text-muted">
                {{
                  readOnly
                    ? '课程正文和已有答疑记录可继续查看。'
                    : '选中原文提问，或在答疑面板选择章节。'
                }}
              </p>
              <p v-if="selectionError" class="mb-5 text-base text-warning" role="alert">
                {{ selectionError }}
              </p>
              <div
                ref="readingColumns"
                class="relative mt-6 lg:mt-0 lg:grid lg:min-h-[calc(100dvh-var(--course-question-offset))] lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start lg:gap-8"
                :style="{ '--course-question-offset': `${courseHeaderHeight + 16}px` }"
              >
                <CourseToc
                  :key="`toc-${task.data.value.id}`"
                  :sections="task.data.value.course.sections"
                  :desktop-offset="courseHeaderHeight + 16"
                />
                <div class="mt-6 min-w-0 space-y-10 wrap-anywhere md:space-y-12 lg:mt-0">
                  <section
                    v-for="section in task.data.value.course.sections"
                    :id="`course-section-${section.id}`"
                    :key="section.id"
                    :style="{ scrollMarginTop: `${courseHeaderHeight + 16}px` }"
                    @mouseup="!readOnly && captureCourseSelection(section, $event)"
                    @keyup="!readOnly && captureCourseSelection(section, $event)"
                    @touchend="!readOnly && captureCourseSelection(section, $event)"
                  >
                    <h2 class="text-lg font-medium md:text-section-title">{{ section.title }}</h2>
                    <template
                      v-for="(block, index) in courseReadingBlocks(section)"
                      :key="`${index}:${block.type}`"
                    >
                      <h3
                        v-if="block.type === 'heading'"
                        class="mt-5 text-base font-medium text-ink"
                      >
                        {{ block.text }}
                      </h3>
                      <CourseCodeBlock
                        v-else-if="block.type === 'code'"
                        class="mt-4"
                        :language="block.language"
                        :code="block.code"
                      />
                      <CourseRichText
                        v-else
                        class="mt-4 [h3+&]:mt-2"
                        :class="{
                          'border-l-2 border-warning pl-4 text-base': block.type === 'hint',
                        }"
                        :text="block.text"
                      />
                    </template>
                  </section>
                </div>
                <Teleport defer to="#course-panel-question" :disabled="!questionExpanded">
                  <CourseQuestionPanel
                    :key="task.data.value.id"
                    :task-id="task.data.value.id"
                    :sections="task.data.value.course.sections"
                    :section="questionSection"
                    :selected-text="questionSelection"
                    :open="questionPanelOpen"
                    :expanded="questionExpanded"
                    :visible="questionPanelVisible"
                    :read-only="readOnly"
                    @open="questionPanelOpen = true"
                    @close="questionPanelOpen = false"
                    @toggle-expand="selectCourseTab(questionExpanded ? returnTab : 'question')"
                    @select-section="askAboutSection"
                    @restore="restoreCourseQuestion"
                  />
                </Teleport>
              </div>
            </div>
            <div
              v-show="courseTab === 'exercise'"
              id="course-panel-exercise"
              role="tabpanel"
              aria-labelledby="course-tab-exercise"
              tabindex="0"
              class="mt-6 focus-visible:outline-2 focus-visible:outline-link"
            >
              <CourseExercisePanel
                v-if="task.data.value.course.exercises && task.data.value.state !== 'READY'"
                :task-id="task.data.value.id"
                :task-version="task.data.value.version"
                :visible="courseTab === 'exercise'"
                :read-only="readOnly"
                :exercises="task.data.value.course.exercises"
                @settled="exerciseSettled"
              />
              <p v-else class="text-base text-muted">
                {{
                  readOnly
                    ? '该课程尚未开始，没有练习记录。'
                    : '开始课程后即可完成练习并查看验收报告。'
                }}
              </p>
              <section
                v-if="task.data.value.state === 'PASSED'"
                class="mt-6 border-t border-hairline-strong pt-5"
                aria-label="课程完成"
              >
                <p class="text-section-title font-medium text-ink">当前课程已完成</p>
                <p class="mt-2 text-base text-muted">可以返回学习计划，继续下一门已解锁的课程。</p>
                <NuxtLink class="action-button mt-4 border-ink" :to="planReturn">
                  返回学习计划
                </NuxtLink>
              </section>
            </div>
          </div>
          <AsyncStatePanel
            v-else
            title="课程内容读取异常"
            description="已保存的课程内容未通过结构校验，请重新读取或联系管理员。"
            tone="warning"
          />
        </template>
      </template>
      <AsyncStatePanel
        v-else
        class="my-6"
        title="旧版笔记任务已停用"
        description="笔记验收前端已移除，历史数据仍保留；请返回学习计划继续课程。"
        tone="warning"
      >
        <template #actions>
          <NuxtLink class="action-button border-ink" :to="planReturn">返回学习计划</NuxtLink>
        </template>
      </AsyncStatePanel>
    </article>
  </div>
</template>
