<script setup lang="ts">
defineProps<{ completed: number; total: number }>()
</script>

<template>
  <div class="flex items-center gap-3">
    <progress
      class="h-1 min-w-0 flex-1 appearance-none overflow-hidden rounded-full bg-hairline-strong [&::-moz-progress-bar]:bg-ink [&::-webkit-progress-bar]:bg-hairline-strong [&::-webkit-progress-value]:bg-ink"
      :value="completed"
      :max="total || 1"
      aria-label="任务完成进度"
    />
    <span class="text-sm tabular-nums text-body">{{ completed }}/{{ total }}</span>
  </div>
</template>
