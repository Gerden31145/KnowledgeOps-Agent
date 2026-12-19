<script setup lang="ts">
import {
  askCourseQuestionInputSchema,
  type AskCourseQuestionInput,
  type CourseQuestionDepth,
  type CourseSection,
} from '@knowledgeops/contracts'
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { useCourseApi } from '../composables/use-course-api'
import { useSessionUser } from '../composables/use-session-user'
import { courseQueryKeys } from '../lib/course-query-keys'
import { isTransientReadError } from '../lib/verification-polling'

const props = defineProps<{
  taskId: string
  sections: CourseSection[]
  section: CourseSection | null
  selectedText: string
  open: boolean
  expanded: boolean
  visible: boolean
  readOnly?: boolean
  desktopOffset: number
}>()
const emit = defineEmits<{
  close: []
  open: []
  toggleExpand: []
  selectSection: [CourseSection | null]
  restore: [AskCourseQuestionInput]
}>()

function selectSection(event: Event) {
  const id = (event.target as HTMLSelectElement).value
  emit('selectSection', props.sections.find((item) => item.id === id) ?? null)
}

const api = useCourseApi()
const queryClient = useQueryClient()
const user = useSessionUser()
const panel = ref<HTMLElement | null>(null)
const launcher = ref<HTMLButtonElement | null>(null)
const dragOffset = ref(0)
const closing = ref(false)
const drawerDuration = 220
let drawerAnimation: Animation | undefined

function closeDrawer() {
  if (closing.value) return
  const drawer = panel.value
  if (
    !drawer ||
    !props.open ||
    props.expanded ||
    window.matchMedia('(min-width: 1024px), (prefers-reduced-motion: reduce)').matches
  ) {
    emit('close')
    return
  }

  // 从当前拖动位置接着下滑，动画结束前保持遮罩和页面滚动锁。
  closing.value = true
  const from = getComputedStyle(drawer).translate
  drawerAnimation?.cancel()
  drawerAnimation = drawer.animate([{ translate: from }, { translate: '0 100%' }], {
    duration: drawerDuration,
    easing: 'ease-in',
    fill: 'forwards',
  })
  drawerAnimation.onfinish = () => emit('close')
}

function clearDrawerAnimation() {
  drawerAnimation?.cancel()
  drawerAnimation = undefined
  closing.value = false
}

let dragStart: { id: number; x: number; y: number } | null = null

function startDrag(event: PointerEvent) {
  if (closing.value || !props.open || props.expanded || !event.isPrimary || event.button !== 0)
    return
  if (event.target instanceof Element && event.target.closest('button')) return
  if (window.matchMedia('(min-width: 1024px)').matches) return
  const header = event.currentTarget as HTMLElement
  header.setPointerCapture(event.pointerId)
  dragStart = { id: event.pointerId, x: event.clientX, y: event.clientY }
}

function moveDrag(event: PointerEvent) {
  if (event.pointerId !== dragStart?.id) return
  const distance = event.clientY - dragStart.y
  dragOffset.value = distance > Math.abs(event.clientX - dragStart.x) ? distance : 0
}

function resetDrag() {
  dragStart = null
  dragOffset.value = 0
}

function finishDrag(event: PointerEvent) {
  if (event.pointerId !== dragStart?.id) return
  moveDrag(event)
  const dismiss = dragOffset.value >= 64
  if (dismiss) closeDrawer()
  resetDrag()
}

const historyElement = ref<HTMLElement | null>(null)
const questionInput = ref<HTMLTextAreaElement | null>(null)
const draft = ref('')
const depth = ref<CourseQuestionDepth>('CONTEXTUAL')
const depthOpen = ref(false)
const depthGroup = ref<HTMLElement | null>(null)
const depthButton = ref<HTMLButtonElement | null>(null)
const depthSlider = ref<HTMLInputElement | null>(null)
const lastAttempt = ref<AskCourseQuestionInput | null>(null)
const storageIssue = ref('')
const depths: { id: CourseQuestionDepth; label: string; description: string }[] = [
  { id: 'QUICK', label: '快速解惑', description: '只解释当前疑问，短答不展开' },
  { id: 'CONTEXTUAL', label: '情境理解', description: '结合本节开发情景与短示例' },
  { id: 'DEEP', label: '深入原理', description: '展开机制、边界与易错点' },
]
const depthIndex = computed({
  get: () => depths.findIndex((item) => item.id === depth.value),
  set: (index: number) => {
    const item = depths[index]
    if (item) depth.value = item.id
  },
})
const currentDepth = computed(() => depths[depthIndex.value])

async function toggleDepth() {
  depthOpen.value = !depthOpen.value
  await nextTick()
  if (depthOpen.value) depthSlider.value?.focus()
  else depthButton.value?.focus()
}

// 手机触摸框内文字或滑轨时，焦点可能暂时落空。只在明确点到或聚焦到框外时关闭。
watch(depthOpen, (open, _, onCleanup) => {
  if (!open) return
  function closeOutside(event: Event) {
    if (depthGroup.value && !event.composedPath().includes(depthGroup.value))
      depthOpen.value = false
  }
  document.addEventListener('pointerdown', closeOutside, true)
  document.addEventListener('focusin', closeOutside, true)
  onCleanup(() => {
    document.removeEventListener('pointerdown', closeOutside, true)
    document.removeEventListener('focusin', closeOutside, true)
  })
})
watch(
  () => props.visible,
  (visible) => {
    if (!visible) depthOpen.value = false
  },
)

// 触摸从滑轨任意位置起拖都连续选档，鼠标和键盘仍走原生 range。
function selectDepthByTouch(event: TouchEvent) {
  const touch = event.touches[0]
  if (!touch || event.touches.length !== 1 || !depthSlider.value) return
  const { left, width } = depthSlider.value.getBoundingClientRect()
  if (!width) return
  const fraction = Math.max(0, Math.min(1, (touch.clientX - left) / width))
  depthIndex.value = Math.round(fraction * (depths.length - 1))
}

const storageKey = computed(() => {
  const userId = user.value?.id
  return userId ? `knowledgeops:course-question-command:v1:${userId}:${props.taskId}` : null
})
const history = useQuery({
  queryKey: computed(() => courseQueryKeys.courseQuestions(props.taskId)),
  queryFn: ({ signal }) => api.getCourseQuestions(props.taskId, signal),
  enabled: computed(() => props.visible),
  staleTime: 0,
  refetchInterval: false,
  refetchIntervalInBackground: false,
})
const latest = computed(() => history.data.value?.questions.at(-1) ?? null)
const latestActive = computed(
  () => latest.value?.status === 'QUEUED' || latest.value?.status === 'RUNNING',
)
const activeQuery = useQuery({
  queryKey: computed(() => courseQueryKeys.courseQuestionActive(props.taskId)),
  queryFn: ({ signal }) => api.getActiveCourseQuestion(props.taskId, signal),
  enabled: computed(() => props.visible && history.isSuccess.value && latestActive.value),
  staleTime: 0,
  retry: false,
  refetchInterval: (query) => {
    if (query.state.error && !isTransientReadError(query.state.error)) return false
    return query.state.data ? 1_000 : false
  },
  refetchIntervalInBackground: false,
})
watch(
  () => activeQuery.data.value,
  async (current, previous) => {
    if (previous && !current) {
      await queryClient.invalidateQueries({
        queryKey: courseQueryKeys.courseQuestions(props.taskId),
      })
    }
  },
)

function clearStoredAttempt() {
  const key = storageKey.value
  if (!key) return
  try {
    window.sessionStorage.removeItem(key)
    storageIssue.value = ''
  } catch {
    storageIssue.value = '浏览器无法更新本地提问记录，请检查存储设置。'
  }
}

function clearAttempt() {
  lastAttempt.value = null
  clearStoredAttempt()
}

const ask = useMutation({
  mutationFn: (input: AskCourseQuestionInput) => api.askCourseQuestion(props.taskId, input),
  onSuccess: async (question) => {
    draft.value = ''
    clearAttempt()
    queryClient.setQueryData(courseQueryKeys.courseQuestionActive(props.taskId), question)
    await queryClient.invalidateQueries({
      queryKey: courseQueryKeys.courseQuestions(props.taskId),
    })
  },
  onError: async () => {
    await queryClient.invalidateQueries({
      queryKey: courseQueryKeys.courseQuestions(props.taskId),
    })
  },
})

const canSubmit = computed(() => draft.value.trim().length >= 2 && !ask.isPending.value)
const sendLabel = computed(() =>
  ask.isPending.value ? 'AI 正在回答…' : ask.error.value ? '重试回答' : '发送问题',
)

function focusComposer(event: MouseEvent) {
  const target = event.target
  if (
    !(target instanceof Element) ||
    target.closest('textarea, select, button, input, [role="group"]')
  ) {
    return
  }
  questionInput.value?.focus()
}

function handleQuestionEnter(event: KeyboardEvent) {
  // 中文输入法确认候选词时，部分浏览器只通过 229 标记这次按键。
  if (event.isComposing || event.keyCode === 229) return
  if (event.altKey || event.metaKey || event.shiftKey) return
  const input = questionInput.value
  if (!input || input.disabled) return

  event.preventDefault()
  if (event.ctrlKey) {
    const { selectionStart, selectionEnd } = input
    if (input.value.length - (selectionEnd - selectionStart) >= input.maxLength) return
    input.setRangeText('\n', selectionStart, selectionEnd, 'end')
    draft.value = input.value
    return
  }
  if (!event.repeat && canSubmit.value) input.form?.requestSubmit()
}

function restoreAttempt() {
  const key = storageKey.value
  if (!key) return
  try {
    const raw = window.sessionStorage.getItem(key)
    if (!raw) return
    const restored = askCourseQuestionInputSchema.parse(JSON.parse(raw))
    lastAttempt.value = restored
    draft.value = restored.question
    depth.value = restored.depth
    emit('restore', restored)
  } catch {
    lastAttempt.value = null
    storageIssue.value = '本地提问记录不可用，请重新选择原文后提问。'
  }
}

async function submit() {
  if (ask.isPending.value) return
  const question = draft.value.trim()
  if (question.length < 2) {
    ask.error.value = new Error('请至少输入两个字的问题。')
    return
  }
  const inputWithoutId = {
    sectionId: props.section?.id ?? '',
    selectedText: props.selectedText,
    question,
    depth: depth.value,
  }
  const previous = lastAttempt.value
  const sameAttempt =
    previous?.sectionId === inputWithoutId.sectionId &&
    previous.selectedText === inputWithoutId.selectedText &&
    previous.question === inputWithoutId.question &&
    previous.depth === inputWithoutId.depth
  const input = {
    ...inputWithoutId,
    requestId: sameAttempt && previous ? previous.requestId : crypto.randomUUID(),
  }
  const key = storageKey.value
  if (!key) {
    storageIssue.value = '无法确认当前用户，本次提问尚未发送。请重新登录后再试。'
    return
  }
  try {
    window.sessionStorage.setItem(key, JSON.stringify(input))
    storageIssue.value = ''
  } catch {
    storageIssue.value = '浏览器无法保存提问记录，本次尚未发送。请检查存储设置后再试。'
    return
  }
  lastAttempt.value = input
  ask.error.value = null
  await ask.mutateAsync(input).catch(() => undefined)
}

function depthLabel(value: CourseQuestionDepth): string {
  return depths.find((item) => item.id === value)?.label ?? value
}

// 两种宽度下回答的换行不同，分别记住阅读位置。停在底部时继续显示最新回答。
const historyOffsets: Partial<Record<'sidebar' | 'expanded', number>> = {}
const historyView = computed(() => (props.expanded ? 'expanded' : 'sidebar'))
const historyAtTop = ref(true)
function rememberHistoryOffset() {
  const list = historyElement.value
  if (!list?.clientHeight) return
  historyAtTop.value = list.scrollTop <= 1
  if (list.scrollHeight - list.scrollTop - list.clientHeight <= 1) {
    delete historyOffsets[historyView.value]
  } else {
    historyOffsets[historyView.value] = list.scrollTop
  }
}
async function restoreHistoryOffset() {
  await nextTick()
  const list = historyElement.value
  if (list && props.visible) {
    list.scrollTop = historyOffsets[historyView.value] ?? list.scrollHeight
    historyAtTop.value = list.scrollTop <= 1
  }
}

function panelKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    if (depthOpen.value) {
      event.preventDefault()
      void toggleDepth()
      return
    }
    if (props.expanded) emit('toggleExpand')
    else closeDrawer()
    return
  }
  if (
    event.key !== 'Tab' ||
    !props.open ||
    window.matchMedia('(min-width: 1024px)').matches ||
    !panel.value
  )
    return
  const focusable = Array.from(
    panel.value.querySelectorAll<HTMLElement>(
      'button:not(:disabled), textarea:not(:disabled), input:not(:disabled), [tabindex="0"]',
    ),
  ).filter((element) => element.offsetParent !== null)
  const first = focusable[0]
  const last = focusable.at(-1)
  if (!first || !last) return
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

watch(
  () => [props.section?.id, props.selectedText],
  () => {
    const previous = lastAttempt.value
    const restored =
      previous !== null &&
      previous.sectionId === (props.section?.id ?? '') &&
      previous.selectedText === props.selectedText
    if (!restored) clearAttempt()
    ask.error.value = null
  },
)
watch([historyView, () => props.visible], restoreHistoryOffset, { flush: 'post' })
watch(
  () => latest.value?.id,
  () => {
    delete historyOffsets.sidebar
    delete historyOffsets.expanded
    void restoreHistoryOffset()
  },
  { flush: 'post' },
)
watch([() => props.open, () => props.section?.id], async ([open, sectionId], [, previousId]) => {
  // 从侧栏展开时 open 会变为 false，此时聚焦输入框会打断页面滚动。
  if (!sectionId || (!open && (!props.expanded || sectionId === previousId))) return
  await nextTick()
  questionInput.value?.focus()
})
watch(
  () => props.open,
  async (open) => {
    clearDrawerAnimation()
    resetDrag()
    const mobile = !window.matchMedia('(min-width: 1024px)').matches
    document.body.style.overflow = open && mobile ? 'hidden' : ''
    if (!mobile || props.expanded) return
    await nextTick()
    if (
      open &&
      props.open &&
      !props.expanded &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      drawerAnimation = panel.value?.animate([{ translate: '0 100%' }, { translate: '0 0' }], {
        duration: drawerDuration,
        easing: 'ease-out',
      })
    }
    if (open && !panel.value?.contains(document.activeElement)) {
      panel.value?.focus({ preventScroll: true })
    } else if (!open) launcher.value?.focus({ preventScroll: true })
  },
)
watch(
  () => props.taskId,
  () => {
    draft.value = ''
    lastAttempt.value = null
    depth.value = 'CONTEXTUAL'
  },
)
onMounted(restoreAttempt)
onBeforeUnmount(() => {
  clearDrawerAnimation()
  document.body.style.overflow = ''
})
</script>

<template>
  <button
    v-if="!open && !expanded"
    ref="launcher"
    class="fixed right-5 bottom-5 z-30 grid size-11 cursor-pointer place-items-center rounded-full border border-ink bg-surface-elevated text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-link lg:hidden"
    type="button"
    :aria-label="readOnly ? '查看答疑记录' : '课程答疑'"
    :title="readOnly ? '查看答疑记录' : '课程答疑'"
    @click="emit('open')"
  >
    <svg
      aria-hidden="true"
      class="size-6"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.7"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d="M8 19 3 22V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4Z" />
      <path d="M9.6 8.8a2.45 2.45 0 1 1 3.65 2.1C12.4 11.4 12 11.8 12 12.6M12 15.5h.01" />
    </svg>
  </button>
  <button
    v-if="open && !expanded"
    class="fixed inset-0 z-40 bg-ink/20 motion-safe:transition-opacity motion-safe:duration-[220ms] starting:opacity-0 lg:hidden"
    :class="{ 'opacity-0': closing }"
    type="button"
    aria-label="关闭课程答疑"
    @click="closeDrawer"
  />
  <aside
    ref="panel"
    class="min-w-0 flex-col overflow-clip border border-hairline-strong bg-surface-elevated [container-type:size] motion-safe:transition-transform"
    :class="
      expanded
        ? 'flex h-dvh max-lg:h-[calc(100dvh-2.75rem)]'
        : [
            'z-50 h-[85dvh] max-lg:[@media(max-height:30rem)]:h-dvh lg:sticky lg:top-[var(--course-question-offset)] lg:z-auto lg:h-[calc(100dvh-var(--course-question-offset))] lg:self-start',
            open ? 'fixed inset-x-0 bottom-0 flex' : 'hidden lg:flex',
          ]
    "
    :style="{
      '--course-question-offset': `${desktopOffset}px`,
      translate: dragOffset ? `0 ${dragOffset}px` : undefined,
      transitionDuration: dragOffset || closing ? '0s' : undefined,
    }"
    tabindex="-1"
    :role="expanded ? 'region' : 'dialog'"
    aria-label="课程选文答疑"
    @keydown="panelKeydown"
  >
    <header
      class="relative flex shrink-0 flex-wrap items-center gap-2 border-b border-hairline p-4 [@container(height<26rem)]:py-2"
      :class="{ 'max-lg:touch-none max-lg:select-none': open && !expanded }"
      @pointerdown="startDrag"
      @pointermove="moveDrag"
      @pointerup="finishDrag"
      @pointercancel="resetDrag"
      @lostpointercapture="resetDrag"
    >
      <span
        v-if="open && !expanded"
        aria-hidden="true"
        class="absolute top-2 left-1/2 h-1 w-10 -translate-x-1/2 rounded-full bg-muted lg:hidden"
      />
      <h2 class="mr-auto text-section-title font-medium">结合原文提问</h2>
      <button
        type="button"
        class="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-body hover:bg-hairline-strong hover:text-ink focus-visible:outline-2 focus-visible:outline-link"
        :aria-label="expanded ? '缩小提问面板' : '展开提问面板'"
        :title="expanded ? '缩小提问面板' : '展开提问面板'"
        :aria-expanded="expanded"
        @click="emit('toggleExpand')"
      >
        <svg
          class="size-5"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path v-if="expanded" d="M21 3l-7 7m0-6v6h6M3 21l7-7m-6 0h6v6" />
          <path v-else d="M14 10l7-7m-6 0h6v6M10 14l-7 7m0-6v6h6" />
        </svg>
      </button>
      <button
        v-if="!expanded"
        class="sr-only focus-visible:not-sr-only focus-visible:action-button lg:hidden"
        type="button"
        aria-label="关闭答疑"
        @click="closeDrawer"
      >
        关闭
      </button>
    </header>

    <div
      ref="historyElement"
      class="min-h-0 flex-1 overflow-y-auto px-4 py-5 wrap-anywhere focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-link"
      :class="{ 'overscroll-y-contain': !expanded || !historyAtTop }"
      role="region"
      aria-label="答疑记录"
      tabindex="0"
      @scroll="rememberHistoryOffset"
    >
      <p
        v-if="section && selectedText === section.title"
        class="border-l-2 border-link pl-3 text-base text-body"
      >
        提问章节：{{ section.title }}
      </p>
      <div v-else-if="section" class="border-l-2 border-link pl-3">
        <p class="text-sm text-muted">{{ section.title }} · 选中原文</p>
        <blockquote class="mt-2 max-h-32 overflow-y-auto whitespace-pre-line text-base text-body">
          {{ selectedText }}
        </blockquote>
      </div>
      <p v-else-if="readOnly" class="text-base text-muted">
        这份计划已取消，只能查看已有答疑记录。
      </p>
      <p v-else-if="!history.data.value?.questions.length" class="text-base text-muted">
        可以直接提问，也可以在下方指定章节，或在课程中选中一段原文。
      </p>

      <div
        class="mt-5 space-y-8 first:mt-0 [@container(width>=40rem)]:space-y-12"
        aria-live="polite"
      >
        <p v-if="history.isPending.value" class="text-base text-muted">正在恢复答疑历史…</p>
        <div v-else-if="history.isError.value" class="text-base text-warning">
          <p>答疑历史暂时读取失败。</p>
          <button class="action-button mt-2" type="button" @click="history.refetch()">
            重新读取
          </button>
        </div>
        <article
          v-for="item in history.data.value?.questions"
          :key="item.id"
          class="space-y-5 [@container(width>=40rem)]:space-y-7"
        >
          <p
            class="ml-auto w-fit max-w-[90%] rounded-3xl bg-link/15 px-4 py-2 whitespace-pre-wrap text-base leading-7 text-ink [@container(width>=40rem)]:max-w-[80%]"
            :title="depthLabel(item.depth)"
          >
            {{ item.question }}
          </p>
          <CourseAnswerMarkdown v-if="item.answer" :text="item.answer" />
          <p v-else-if="item.status === 'FAILED'" class="text-base text-warning">
            本次回答未完成，可以重新提问。
          </p>
          <p v-else class="text-base text-muted">回答仍在处理中，可稍后刷新历史。</p>
        </article>
      </div>
    </div>

    <form
      v-if="!readOnly"
      class="shrink-0 p-3 [@container(width>=40rem)]:px-4"
      @submit.prevent="submit"
    >
      <div
        class="cursor-text rounded-3xl border border-hairline-strong bg-surface-card p-2 focus-within:border-link"
        @click="focusComposer"
      >
        <textarea
          ref="questionInput"
          v-model="draft"
          class="block field-sizing-content max-h-[min(10.25rem,22cqh)] min-h-11 w-full resize-none overflow-y-auto overscroll-y-contain bg-transparent px-2 py-2.5 text-base leading-6 text-ink outline-none placeholder:text-muted"
          maxlength="1000"
          rows="1"
          :placeholder="section ? '结合原文，输入你的问题…' : '输入你的问题…'"
          aria-label="你的问题"
          aria-describedby="course-question-shortcuts"
          :disabled="ask.isPending.value"
          @keydown.enter="handleQuestionEnter"
        />
        <div class="relative mt-1 flex items-center justify-end gap-1">
          <select
            class="mr-auto field-sizing-content min-h-11 min-w-0 max-w-96 cursor-pointer truncate rounded-lg bg-surface-card px-2 text-sm text-body-strong hover:bg-hairline focus-visible:outline-2 focus-visible:outline-link [@container(width<20rem)]:px-0"
            aria-label="提问章节"
            :title="section?.title ?? '不指定章节'"
            :value="section?.id ?? ''"
            :disabled="ask.isPending.value"
            @change="selectSection"
          >
            <option value="">不指定章节</option>
            <option v-for="item in sections" :key="item.id" :value="item.id">
              {{ item.title }}
            </option>
          </select>
          <div ref="depthGroup" class="relative flex shrink-0 justify-end">
            <button
              ref="depthButton"
              type="button"
              class="flex min-h-11 cursor-pointer items-center gap-1 rounded-full border-4 border-transparent bg-clip-padding px-2.5 text-sm text-body-strong hover:bg-hairline focus-visible:outline-2 focus-visible:outline-link disabled:opacity-50 aria-expanded:bg-hairline-strong [@container(width<20rem)]:px-1"
              :aria-expanded="depthOpen"
              :disabled="ask.isPending.value"
              title="调整回答深度"
              @mousedown.prevent
              @click="toggleDepth"
            >
              <span class="sr-only">回答深度，</span>{{ currentDepth?.label }}
              <svg
                aria-hidden="true"
                class="size-3.5 text-muted"
                :class="{ 'rotate-180': depthOpen }"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
              >
                <path d="m4 10 4-4 4 4" />
              </svg>
            </button>
            <div
              v-if="depthOpen"
              class="absolute right-0 bottom-full z-10 mb-2 w-[min(15rem,100cqw-6rem)] rounded-2xl border border-hairline-strong bg-surface-elevated px-4 pt-3 pb-1"
              role="group"
              tabindex="-1"
              aria-label="调整回答深度"
            >
              <div class="flex items-center justify-between gap-2">
                <span class="text-sm text-muted">回答深度</span>
                <span class="font-medium text-ink">{{ currentDepth?.label }}</span>
              </div>
              <p id="course-depth-description" class="mt-1 text-sm text-body">
                {{ currentDepth?.description }}
              </p>
              <div class="relative flex h-11 items-center">
                <div
                  aria-hidden="true"
                  class="relative flex h-4 w-full items-center justify-between rounded-full bg-hairline-strong px-2.5"
                >
                  <span
                    class="absolute left-0 h-full rounded-full bg-link"
                    :class="{ 'w-1/2': depth === 'CONTEXTUAL', 'w-full': depth === 'DEEP' }"
                  />
                  <span
                    v-for="(item, index) in depths"
                    :key="item.id"
                    class="relative size-1 rounded-full"
                    :class="index <= depthIndex ? 'bg-muted-soft' : 'bg-muted'"
                  />
                </div>
                <input
                  ref="depthSlider"
                  v-model.number="depthIndex"
                  type="range"
                  min="0"
                  :max="depths.length - 1"
                  step="1"
                  aria-label="回答深度"
                  :aria-valuetext="currentDepth?.label"
                  aria-describedby="course-depth-description"
                  class="absolute inset-0 h-full w-full cursor-pointer touch-none appearance-none rounded-full bg-transparent focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-link [&::-moz-range-thumb]:size-6 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-ink [&::-webkit-slider-thumb]:size-6 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-ink"
                  @touchstart.prevent="selectDepthByTouch"
                  @touchmove.prevent="selectDepthByTouch"
                  @keydown.enter.prevent="toggleDepth"
                />
              </div>
            </div>
          </div>
          <button
            class="peer flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full border-4 border-transparent bg-link bg-clip-padding text-canvas hover:bg-ink focus-visible:outline-2 focus-visible:outline-link disabled:cursor-not-allowed disabled:bg-hairline-strong disabled:text-body"
            type="submit"
            :aria-label="sendLabel"
            aria-describedby="course-question-shortcuts"
            :disabled="!canSubmit"
          >
            <span
              v-if="ask.isPending.value"
              aria-hidden="true"
              class="size-4 rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin"
            />
            <svg
              v-else
              aria-hidden="true"
              class="size-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M12 20V4m-8 8 8-8 8 8" />
            </svg>
          </button>
          <div
            id="course-question-shortcuts"
            role="tooltip"
            class="pointer-events-none invisible absolute right-1 bottom-full z-10 mb-1 grid grid-cols-[auto_auto] gap-x-5 gap-y-1 rounded-lg border border-hairline-strong bg-canvas px-3 py-2 text-sm text-ink"
            :class="{ 'peer-hover:visible peer-focus-visible:visible': canSubmit && !depthOpen }"
          >
            <span>发送</span>
            <kbd class="text-right font-body text-muted">Enter</kbd>
            <span>换行</span>
            <kbd class="text-right font-body text-muted">Ctrl + Enter</kbd>
          </div>
        </div>
      </div>
      <p v-if="storageIssue" class="mt-2 text-sm text-warning" role="alert">
        {{ storageIssue }}
      </p>
      <p v-if="ask.error.value" class="mt-2 text-sm text-warning" role="alert">
        {{ ask.error.value.message }}；问题已保留，可重试。
      </p>
    </form>
  </aside>
</template>
