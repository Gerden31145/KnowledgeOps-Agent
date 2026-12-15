import * as Sentry from '@sentry/nuxt'
import {
  sanitizeSentryEvent,
  sentryPrivacyOptions,
} from '@knowledgeops/observability/sentry-privacy'

const dsn = process.env.SENTRY_DSN

if (dsn) {
  Sentry.init({
    ...sentryPrivacyOptions,
    dsn,
    environment:
      process.env.NUXT_PUBLIC_SENTRY_ENVIRONMENT ?? process.env.NODE_ENV ?? 'development',
    release: process.env.APP_VERSION ?? process.env.NUXT_PUBLIC_APP_VERSION ?? 'development',
    initialScope: { tags: { service: 'web' } },
    beforeSend: sanitizeSentryEvent,
  })
}
