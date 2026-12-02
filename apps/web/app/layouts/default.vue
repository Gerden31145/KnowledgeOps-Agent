<template>
  <div class="min-h-screen bg-canvas text-ink">
    <a
      class="fixed top-3 left-3 z-50 min-h-11 -translate-y-24 rounded-full border border-ink bg-canvas px-6 py-3 font-mono text-caption tracking-label uppercase transition-transform focus:translate-y-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-link"
      href="#main-content"
    >
      跳到主要内容
    </a>

    <header
      class="mx-auto grid h-14 max-w-7xl grid-cols-[1fr_auto_1fr] items-center border-b border-hairline px-4 sm:px-6 lg:px-10"
    >
      <span class="text-sm text-muted">学习工作台</span>
      <NuxtLink
        class="inline-flex min-h-11 items-center font-display text-sm font-normal tracking-display uppercase focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-link"
        to="/"
      >
        KnowledgeOps
      </NuxtLink>
      <span class="text-right font-mono text-caption tracking-label text-muted uppercase"
        >学习 · 实践 · 反馈</span
      >
    </header>

    <slot />

    <SiteFooter />
  </div>
</template>
