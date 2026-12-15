import * as Sentry from '@sentry/nuxt'
import {
  sanitizeSentryEvent,
  sentryPrivacyOptions,
} from '@knowledgeops/observability/sentry-privacy'

import { KnowledgeOpsApiError } from './app/lib/knowledge-ops-api'

const configuration = useRuntimeConfig()
const dsn = configuration.public.sentry.dsn

if (dsn) {
  Sentry.init({
    ...sentryPrivacyOptions,
    dsn,
    environment: configuration.public.sentry.environment,
    release: configuration.public.appVersion,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    beforeSend(event, hint) {
      if (hint.originalException instanceof KnowledgeOpsApiError) {
        if (hint.originalException.status < 500) return null
        if (hint.originalException.requestId) {
          event.tags = { ...event.tags, requestId: hint.originalException.requestId }
        }
      }
      return sanitizeSentryEvent(event)
    },
  })
}
