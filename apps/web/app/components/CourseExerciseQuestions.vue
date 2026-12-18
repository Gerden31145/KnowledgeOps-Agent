<script setup lang="ts">
import type { PublicExerciseSet } from '@knowledgeops/contracts'
import { computed, nextTick, ref } from 'vue'
import { parseCourseInlineText } from '../lib/course-rich-text'

const props = defineProps<{
  questions: PublicExerciseSet['multipleChoice']
  disabled: boolean
}>()
const answers = defineModel<Record<string, string>>({ required: true })
const current = ref(0)
const reviewing = computed(() => current.value === props.questions.length)
const missing = computed(() =>
  props.questions.flatMap((q, i) => (answers.value[q.id] ? [] : [i + 1])),
)
const root = ref<HTMLElement | null>(null)
const pages = ref<HTMLElement | null>(null)

async function goTo(index: number) {
  if (props.disabled || index < 0 || index > props.questions.length || index === current.value)
    return
  const direction = Math.sign(index - current.value)
  current.value = index
  await nextTick()
  if (!root.value || !pages.value || index !== current.value) return
  const target = pages.value.querySelector<HTMLElement>('[data-current="true"]')
  target?.focus({ preventScroll: true })
  root.value.scrollIntoView({ block: 'start', behavior: 'instant' })
  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    target?.animate(
      [
        { transform: `translateX(${direction * 12}%)`, opacity: 0.45 },
        { transform: 'none', opacity: 1 },
      ],
      { duration: 200, easing: 'ease-out' },
    )
  }
}

let start: Touch | undefined
function startSwipe(event: TouchEvent) {
  start = undefined
  if (event.touches.length !== 1 || window.matchMedia('(min-width: 64rem)').matches) return
  if (event.target instanceof Element && event.target.closest('figure, pre, textarea, button, a'))
    return
  start = event.touches[0]
}

function finishSwipe(event: TouchEvent) {
  const from = start
  start = undefined
  const end = event.changedTouches[0]
  if (!from || !end || from.identifier !== end.identifier) return
  const dx = end.clientX - from.clientX
  const dy = end.clientY - from.clientY
  if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.5) return
  if (event.cancelable) event.preventDefault()
  void goTo(current.value - Math.sign(dx))
}
</script>

<template>
  <div ref="root" class="scroll-mt-14">
    <div class="lg:hidden">
      <div class="flex items-center justify-between">
        <h3 class="text-lg font-medium">{{ reviewing ? '答题确认' : '课后练习' }}</h3>
        <span class="text-sm tabular-nums text-muted" role="status">
          已答 {{ questions.length - missing.length }}/{{ questions.length }}
        </span>
      </div>
      <p class="mt-1 text-sm text-muted">选择题全部必答，答对 3 道即可通过。</p>
      <nav aria-label="选择题跳转" class="my-4 flex gap-3 border-b border-hairline pb-4">
        <button
          v-for="(question, index) in questions"
          :key="question.id"
          type="button"
          class="flex size-11 items-center justify-center rounded-full border text-sm tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-link"
          :class="
            index === current
              ? 'border-ink bg-ink text-canvas'
              : answers[question.id]
                ? 'border-hairline-strong bg-surface-elevated text-ink'
                : 'border-hairline-strong text-muted'
          "
          :aria-current="index === current ? 'step' : undefined"
          :aria-label="`第 ${index + 1} 题，${answers[question.id] ? '已答' : '未答'}`"
          :disabled="disabled"
          @click="goTo(index)"
        >
          {{ index + 1 }}<span v-if="answers[question.id]" class="ml-0.5 text-xs">✓</span>
        </button>
      </nav>
    </div>

    <div
      ref="pages"
      class="max-lg:overflow-x-clip"
      @touchstart.passive="startSwipe"
      @touchcancel="start = undefined"
      @touchend="finishSwipe"
    >
      <fieldset
        v-for="(question, index) in questions"
        :key="question.id"
        :data-current="index === current"
        :class="{ 'max-lg:hidden': current !== index }"
        class="min-w-0 wrap-anywhere outline-none lg:border-t lg:border-hairline lg:py-4"
        :disabled="disabled"
        :aria-label="`${index + 1}. ${question.prompt}`"
        tabindex="-1"
      >
        <legend class="text-sm text-muted lg:sr-only">第 {{ index + 1 }} 题 · 单选题</legend>
        <div class="mb-4 text-base font-medium max-lg:mt-2">
          <span class="hidden lg:float-left lg:mr-2 lg:block">{{ index + 1 }}.</span>
          <CourseRichText :text="question.prompt" class="[&>p]:text-ink" />
        </div>
        <label
          v-for="(option, optionIndex) in question.options"
          :key="option.id"
          class="relative mt-2 flex min-h-11 cursor-pointer items-start gap-3 text-body max-lg:rounded-lg max-lg:border max-lg:p-3 max-lg:text-description max-lg:has-focus-visible:outline-2 max-lg:has-focus-visible:-outline-offset-2 max-lg:has-focus-visible:outline-link lg:text-base"
          :class="
            answers[question.id] === option.id
              ? 'max-lg:border-ink max-lg:bg-surface-elevated max-lg:text-ink'
              : 'max-lg:border-hairline-strong'
          "
        >
          <input
            v-model="answers[question.id]"
            type="radio"
            :name="`exercise-${question.id}`"
            :value="option.id"
            :aria-label="option.text"
            class="max-lg:absolute max-lg:size-5 max-lg:opacity-0"
          />
          <span aria-hidden="true" class="w-4 shrink-0 font-mono lg:hidden">{{
            String.fromCharCode(65 + optionIndex)
          }}</span>
          <span class="min-w-0 flex-1 whitespace-pre-line">
            <template
              v-for="(part, partIndex) in parseCourseInlineText(option.text)"
              :key="partIndex"
            >
              <code v-if="part.type === 'code'" class="font-mono text-body-strong">{{
                part.text
              }}</code>
              <template v-else>{{ part.text }}</template>
            </template>
          </span>
          <span v-if="answers[question.id] === option.id" aria-hidden="true" class="lg:hidden"
            >✓</span
          >
        </label>
      </fieldset>
      <div
        :data-current="reviewing"
        :class="{ 'max-lg:hidden': !reviewing }"
        class="outline-none"
        role="group"
        aria-label="开放追问与提交"
        tabindex="-1"
      >
        <p v-if="missing.length" class="text-sm text-warning lg:hidden" role="status">
          第 {{ missing.join('、') }} 题未答，点击上方题号补答。
        </p>
        <p class="mt-2 text-sm text-muted lg:hidden">
          开放追问选做，AI 点评不影响验收。跳过后，通过课程仍可查看参考答案。
        </p>
        <slot />
      </div>
    </div>
    <div
      class="sticky bottom-0 z-10 mt-4 flex justify-between gap-3 border-t border-hairline bg-canvas py-3 lg:hidden"
    >
      <button
        type="button"
        class="action-button text-sm"
        :disabled="disabled || current === 0"
        @click="goTo(current - 1)"
      >
        ← 上一题
      </button>
      <button
        v-if="!reviewing"
        type="button"
        class="action-button border-ink text-sm"
        :disabled="disabled"
        @click="goTo(current + 1)"
      >
        {{ current === questions.length - 1 ? '继续' : '下一题' }} →
      </button>
    </div>
  </div>
</template>
