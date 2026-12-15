import { initNodeSentry } from '@knowledgeops/observability'

import { readWorkerEnvironment } from './config/environment.js'

export const workerEnvironment = readWorkerEnvironment()
export const workerSentryEnabled = initNodeSentry({
  dsn: workerEnvironment.SENTRY_DSN,
  environment: workerEnvironment.NODE_ENV,
  release: workerEnvironment.APP_VERSION,
  service: 'worker',
})
