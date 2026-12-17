<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'

const props = defineProps<{
  label: string
  queuedAt: string | null
}>()

const now = ref(Date.now())
const elapsed = computed(() => {
  if (!props.queuedAt) return null
  const seconds = Math.max(0, Math.floor((now.value - Date.parse(props.queuedAt)) / 1_000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
})

let timer: number | undefined
onMounted(() => {
  timer = window.setInterval(() => {
    now.value = Date.now()
  }, 1_000)
})
onUnmounted(() => window.clearInterval(timer))
</script>

<template>
  <div class="mt-6 h-1 overflow-hidden bg-hairline" role="progressbar" :aria-label="label">
    <div
      class="generation-progress h-full w-1/3 bg-ink motion-reduce:w-full motion-reduce:opacity-35"
    />
  </div>
  <p v-if="elapsed" class="mt-3 text-base text-muted tabular-nums" aria-hidden="true">
    已等待 {{ elapsed }}
  </p>
</template>

<style scoped>
@media (prefers-reduced-motion: no-preference) {
  .generation-progress {
    animation: generation-progress 1.8s ease-in-out infinite;
  }
}

@keyframes generation-progress {
  from {
    transform: translateX(-100%);
  }
  to {
    transform: translateX(300%);
  }
}
</style>
