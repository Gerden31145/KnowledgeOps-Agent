<script setup lang="ts">
import { useHead } from '#imports'
import { ref } from 'vue'
import { useQueryClient } from '@tanstack/vue-query'
import { useSessionApi } from '../composables/use-session-api'
import { useSessionUser } from '../composables/use-session-user'
import { goalDraftKey } from '../lib/workspace-entry'

const user = useSessionUser()
const api = useSessionApi()
const queryClient = useQueryClient()
const loggingOut = ref(false)
const logoutError = ref('')
const failedAvatar = ref('')

async function logout() {
  if (loggingOut.value) return
  loggingOut.value = true
  logoutError.value = ''
  try {
    await api.logout()
    try {
      window.sessionStorage.removeItem(goalDraftKey)
    } catch {
      /* 会话仍会退出 */
    }
    queryClient.clear()
    user.value = null
    window.location.assign('/login')
  } catch {
    logoutError.value = '退出未完成，请检查网络后重试。'
    loggingOut.value = false
  }
}

useHead({
  meta: [{ name: 'robots', content: 'noindex,nofollow' }],
})
</script>

<template>
  <div class="flex min-h-screen flex-col bg-canvas text-ink">
    <a
      class="fixed top-3 left-3 z-50 min-h-11 -translate-y-24 rounded-full border border-ink bg-canvas px-6 py-3 font-mono text-caption tracking-label uppercase transition-transform focus:translate-y-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-link"
      href="#workspace-content"
    >
      跳到主要内容
    </a>

    <header class="border-b border-hairline">
      <div
        class="mx-auto flex min-h-16 max-w-7xl items-center justify-between gap-3 px-4 py-2 sm:px-6 md:py-3 lg:px-10"
      >
        <NuxtLink
          class="inline-flex min-h-11 items-center font-display text-sm font-normal tracking-display uppercase focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-link"
          to="/"
        >
          KnowledgeOps
        </NuxtLink>
        <NuxtLink v-if="!user" class="action-button" to="/login">登录</NuxtLink>
        <div v-else class="flex items-center gap-3">
          <button
            type="button"
            popovertarget="workspace-account"
            :aria-label="`账户选项，${user.githubLogin}`"
            class="grid size-11 cursor-pointer place-items-center rounded-full hover:bg-surface-elevated focus-visible:outline-2 focus-visible:outline-link"
          >
            <img
              v-if="failedAvatar !== user.githubLogin"
              :key="user.githubLogin"
              :src="`https://github.com/${encodeURIComponent(user.githubLogin)}.png?size=80`"
              alt=""
              loading="lazy"
              referrerpolicy="no-referrer"
              class="size-9 rounded-full border border-hairline-strong"
              @error="failedAvatar = user.githubLogin"
            />
            <span
              v-else
              class="grid size-9 place-items-center rounded-full border border-hairline-strong bg-surface-elevated"
            >
              {{ user.githubLogin.charAt(0).toUpperCase() }}
            </span>
          </button>
          <div
            id="workspace-account"
            :key="user.id"
            popover="auto"
            class="absolute inset-auto top-16 right-4 m-0 w-52 border border-hairline-strong bg-surface-soft px-4 text-ink sm:right-6 md:top-17 lg:right-[max(2.5rem,calc(50%_-_37.5rem))]"
          >
            <p class="truncate border-b border-hairline py-3 text-sm text-muted">
              {{ user.githubLogin }}
            </p>
            <button
              type="button"
              class="min-h-11 w-full cursor-pointer text-left text-sm hover:underline focus-visible:outline-2 focus-visible:outline-link"
              :disabled="loggingOut"
              popovertarget="workspace-account"
              popovertargetaction="hide"
              @click="logout"
            >
              {{ loggingOut ? '正在退出…' : '退出登录' }}
            </button>
          </div>
        </div>
      </div>
      <p
        v-if="logoutError"
        role="alert"
        class="mx-auto max-w-7xl px-4 pb-4 text-warning sm:px-6 lg:px-10"
      >
        {{ logoutError }}
      </p>
    </header>

    <main
      id="workspace-content"
      class="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6 md:py-10 lg:px-10"
    >
      <slot />
    </main>

    <SiteFooter />
  </div>
</template>
