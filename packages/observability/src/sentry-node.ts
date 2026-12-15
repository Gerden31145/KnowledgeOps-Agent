import * as Sentry from '@sentry/node'
import type { NodeOptions } from '@sentry/node'
import type { ServiceName } from '@knowledgeops/contracts'

import { sanitizeSentryEvent, sentryPrivacyOptions } from './sentry-privacy.js'

interface NodeSentryConfiguration {
  dsn?: string | undefined
  environment: string
  release: string
  service: Extract<ServiceName, 'api' | 'worker'>
  transport?: NodeOptions['transport'] | undefined
}

export function initNodeSentry(configuration: NodeSentryConfiguration) {
  if (!configuration.dsn) return false

  Sentry.init({
    ...sentryPrivacyOptions,
    dsn: configuration.dsn,
    environment: configuration.environment,
    release: configuration.release,
    initialScope: { tags: { service: configuration.service } },
    integrations: (integrations) =>
      integrations.filter((integration) => integration.name !== 'ProcessSession'),
    beforeSend: sanitizeSentryEvent,
    ...(configuration.transport ? { transport: configuration.transport } : {}),
  })
  return true
}

export type NodeSentryTransport = NodeOptions['transport']

export function captureNodeException(
  exception: unknown,
  context: { requestId?: string | undefined; service: 'api' | 'worker' },
) {
  Sentry.withScope((scope) => {
    scope.setTag('service', context.service)
    if (context.requestId) scope.setTag('requestId', context.requestId)
    Sentry.captureException(exception)
  })
}

export function closeNodeSentry() {
  return Sentry.close()
}
