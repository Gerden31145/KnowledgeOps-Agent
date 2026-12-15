import 'reflect-metadata'
import { BadRequestException, Controller, Get, type INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import {
  closeNodeSentry,
  initNodeSentry,
  StructuredLogger,
  type NodeSentryTransport,
  type StructuredLogEntry,
} from '@knowledgeops/observability'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createHttpRequestLogger } from '../src/observability/http-request-logger.js'
import { UnexpectedExceptionFilter } from '../src/observability/unexpected-exception.filter.js'

@Controller()
class FailureFixtureController {
  @Get('bad-request')
  badRequest() {
    throw new BadRequestException('invalid fixture')
  }

  @Get('unexpected-failure')
  unexpectedFailure() {
    throw new Error('private answer in the original exception')
  }
}

describe('HTTP exception observability', () => {
  let app: INestApplication
  let baseUrl: string
  const envelopes: unknown[] = []
  const logs: StructuredLogEntry[] = []
  const release = 'a'.repeat(40)

  beforeAll(async () => {
    const transport: NodeSentryTransport = () => ({
      send: async (envelope) => {
        envelopes.push(envelope)
        return {}
      },
      flush: async () => true,
    })
    initNodeSentry({
      dsn: 'https://public@o0.ingest.sentry.io/1',
      environment: 'test',
      release,
      service: 'api',
      transport,
    })
    const logger = new StructuredLogger({
      service: 'api',
      release,
      write: (entry) => logs.push(entry),
    })
    const module = await Test.createTestingModule({
      controllers: [FailureFixtureController],
    }).compile()
    app = module.createNestApplication({ logger })
    app.use(createHttpRequestLogger(logger))
    app.useGlobalFilters(new UnexpectedExceptionFilter(app.getHttpAdapter()))
    await app.listen(0, '127.0.0.1')
    baseUrl = await app.getUrl()
  })

  afterAll(async () => {
    if (app) await app.close()
    await closeNodeSentry()
  })

  it('correlates a real 500 response, request log and sanitized Sentry event', async () => {
    const badResponse = await fetch(`${baseUrl}/bad-request`)
    expect(badResponse.status).toBe(400)
    expect(envelopes).toHaveLength(0)

    const response = await fetch(`${baseUrl}/unexpected-failure?goal=private-goal`)
    expect(response.status).toBe(500)
    const requestId = response.headers.get('x-request-id')
    expect(requestId).toBeTruthy()
    expect(envelopes).toHaveLength(1)

    const eventJson = JSON.stringify(envelopes[0])
    expect(eventJson).toContain(requestId)
    expect(eventJson).toContain(release)
    expect(eventJson).not.toContain('private answer')
    expect(eventJson).not.toContain('private-goal')

    const requestLog = logs.find(
      (entry) =>
        entry.message === 'http.request.completed' &&
        JSON.stringify(entry.data).includes('/unexpected-failure'),
    )
    expect(requestLog).toMatchObject({ release })
    expect(JSON.stringify(requestLog?.data)).toContain(requestId)
    expect(JSON.stringify(requestLog?.data)).toContain('500')
    expect(JSON.stringify(requestLog?.data)).not.toContain('private-goal')
  })
})
