import * as Sentry from '@sentry/nuxt'
import { defineNuxtPlugin, useSessionUser } from '#imports'
import { watch } from 'vue'

export default defineNuxtPlugin(() => {
  const user = useSessionUser()
  watch(
    user,
    (current) => {
      Sentry.setUser(current ? { id: current.id } : null)
    },
    { immediate: true },
  )
})
