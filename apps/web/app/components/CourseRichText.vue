<script setup lang="ts">
import { computed } from 'vue'

import { parseCourseInlineText, parseCourseRichText } from '../lib/course-rich-text'

const props = defineProps<{ text: string }>()
const blocks = computed(() =>
  parseCourseRichText(props.text).map((block) =>
    block.type === 'text' ? { ...block, parts: parseCourseInlineText(block.text) } : block,
  ),
)
</script>

<template>
  <div class="min-w-0 max-w-full space-y-4">
    <template v-for="(block, index) in blocks" :key="`${index}:${block.type}`">
      <CourseCodeBlock v-if="block.type === 'code'" :code="block.code" :language="block.language" />
      <p v-else class="whitespace-pre-line text-body">
        <template v-for="(part, partIndex) in block.parts" :key="partIndex">
          <code
            v-if="part.type === 'code'"
            class="break-words border border-hairline bg-surface-soft px-1 py-0.5 font-mono text-base text-body-strong"
            >{{ part.text }}</code
          >
          <span v-else>{{ part.text }}</span>
        </template>
      </p>
    </template>
  </div>
</template>
