import { workerEnvironment, workerSentryEnabled } from './instrument.js'
import 'reflect-metadata'

import { StructuredLogger } from '@knowledgeops/observability'
import { NestFactory } from '@nestjs/core'

import { WorkerModule } from './worker.module.js'

const bootstrapLogger = new StructuredLogger({
  service: 'worker',
  release: workerEnvironment.APP_VERSION,
})

async function bootstrap() {
  const logger = new StructuredLogger({
    service: 'worker',
    release: workerEnvironment.APP_VERSION,
    minimumLevel: workerEnvironment.LOG_LEVEL,
  })
  const application = await NestFactory.createApplicationContext(WorkerModule, { logger })
  application.enableShutdownHooks()
  logger.log({ event: 'service.started', sentryEnabled: workerSentryEnabled }, 'Bootstrap')
}

void bootstrap().catch((error: unknown) => {
  bootstrapLogger.error(error, 'WorkerBootstrap')
  process.exitCode = 1
})
