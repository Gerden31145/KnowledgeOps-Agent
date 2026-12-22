<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import { loadCourseHighlighter } from '../lib/course-highlighter'
import { resolveCourseCodeLanguage } from '../lib/course-rich-text'

const props = defineProps<{
  code: string
  language: string | null
}>()

const codeElement = ref<HTMLElement | null>(null)
const highlightFailed = ref(false)
const copyState = ref<'idle' | 'copying' | 'copied' | 'failed'>('idle')
const languageLabel = computed(() => props.language?.toUpperCase() || 'TEXT')
const copyLabel = computed(() => {
  if (copyState.value === 'copying') return '复制中…'
  if (copyState.value === 'copied') return '已复制'
  if (copyState.value === 'failed') return '复制失败'
  return '复制代码'
})
let renderRevision = 0
let copyRevision = 0
let copyTimer: ReturnType<typeof setTimeout> | null = null

function clearCopyTimer() {
  if (copyTimer) clearTimeout(copyTimer)
  copyTimer = null
}

async function renderCode() {
  const revision = ++renderRevision
  copyRevision += 1
  clearCopyTimer()
  copyState.value = 'idle'
  highlightFailed.value = false
  const element = codeElement.value
  if (!element) return

  const code = props.code
  const language = resolveCourseCodeLanguage(props.language, code)
  element.textContent = code
  element.removeAttribute('data-highlighted')
  element.className = 'hljs block whitespace-pre text-body-strong'
  if (!language) return

  try {
    const highlighter = await loadCourseHighlighter(language)
    if (revision !== renderRevision || codeElement.value !== element) return
    element.textContent = code
    element.classList.add(`language-${language}`)
    highlighter.highlightElement(element)
  } catch {
    if (revision !== renderRevision || codeElement.value !== element) return
    element.textContent = code
    element.removeAttribute('data-highlighted')
    highlightFailed.value = true
  }
}

watch([() => props.code, () => props.language, codeElement], () => void renderCode(), {
  immediate: true,
  flush: 'post',
})

async function copyCode() {
  if (copyState.value === 'copying') return
  const revision = ++copyRevision
  clearCopyTimer()
  copyState.value = 'copying'
  try {
    if (!navigator.clipboard) throw new Error('Clipboard API is unavailable')
    await navigator.clipboard.writeText(props.code)
    if (revision !== copyRevision) return
    copyState.value = 'copied'
    copyTimer = setTimeout(() => {
      if (revision === copyRevision) copyState.value = 'idle'
      copyTimer = null
    }, 2_000)
  } catch {
    if (revision === copyRevision) copyState.value = 'failed'
  }
}

onBeforeUnmount(() => {
  renderRevision += 1
  copyRevision += 1
  clearCopyTimer()
})
</script>

<template>
  <figure class="min-w-0 max-w-full overflow-hidden border border-hairline bg-surface-soft">
    <div
      class="flex min-h-11 select-none items-center justify-between gap-3 border-b border-hairline px-3 py-1 max-lg:[#course-panel-content_section_&]:pr-14"
    >
      <span class="font-mono text-caption tracking-label text-muted">{{ languageLabel }}</span>
      <button
        class="action-button min-h-11 shrink-0 border-hairline px-3 py-1 text-sm"
        type="button"
        :disabled="copyState === 'copying'"
        @click="copyCode"
      >
        <svg
          class="size-4"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          aria-hidden="true"
        >
          <rect x="8" y="8" width="11" height="11" />
          <path d="M16 8V5H5v11h3" />
        </svg>
        {{ copyLabel }}
      </button>
    </div>
    <pre
      class="m-0 max-w-full overflow-x-auto p-4 font-mono text-sm leading-6 focus-visible:outline-2 focus-visible:outline-link"
      tabindex="0"
      :aria-label="`${languageLabel} 代码，可横向滚动`"
    ><code ref="codeElement" class="hljs block whitespace-pre text-body-strong">{{ code }}</code></pre>
    <p v-if="copyState === 'copied'" class="sr-only" role="status">代码已复制到剪贴板。</p>
    <p
      v-if="copyState === 'failed'"
      class="border-t border-hairline px-4 py-3 text-base text-warning"
      role="alert"
    >
      无法访问剪贴板，请在代码区手动选择并复制。
    </p>
    <p
      v-if="highlightFailed"
      class="border-t border-hairline px-4 py-3 text-base text-muted"
      role="status"
    >
      代码高亮暂不可用，已保留原文。
    </p>
  </figure>
</template>

<style scoped>
:deep(.hljs-keyword),
:deep(.hljs-selector-tag),
:deep(.hljs-literal),
:deep(.hljs-name) {
  color: var(--color-link);
}

:deep(.hljs-string),
:deep(.hljs-attr),
:deep(.hljs-template-tag),
:deep(.hljs-template-variable) {
  color: var(--color-success);
}

:deep(.hljs-number),
:deep(.hljs-symbol),
:deep(.hljs-bullet),
:deep(.hljs-meta) {
  color: var(--color-warning);
}

:deep(.hljs-comment),
:deep(.hljs-quote) {
  color: var(--color-muted);
}

:deep(.hljs-title),
:deep(.hljs-section),
:deep(.hljs-built_in),
:deep(.hljs-type) {
  color: var(--color-body-strong);
}
</style>
