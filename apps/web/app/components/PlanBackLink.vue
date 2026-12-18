<script setup lang="ts">
import type { RouteLocationRaw } from 'vue-router'

defineProps<{ to: RouteLocationRaw }>()
</script>

<template>
  <NuxtLink
    class="-mt-6 mb-1 flex min-h-11 w-fit items-center text-sm text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-link md:-mt-8 md:text-base"
    :to="to"
  >
    ← 返回学习计划
  </NuxtLink>
</template>
