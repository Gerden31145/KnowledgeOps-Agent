import { useRuntimeConfig } from '#app'

import { createProductEventsApi } from '../lib/product-events'

export function useProductEvents() {
  return createProductEventsApi(useRuntimeConfig().public.apiBaseUrl)
}
