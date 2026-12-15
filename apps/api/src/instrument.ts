import { initNodeSentry } from '@knowledgeops/observability'

import { readApiEnvironment } from './config/environment.js'

export const apiEnvironment = readApiEnvironment()
export const apiSentryEnabled = initNodeSentry({
  dsn: apiEnvironment.SENTRY_DSN,
  environment: apiEnvironment.NODE_ENV,
  release: apiEnvironment.APP_VERSION,
  service: 'api',
})
