import {
  BadRequestException,
  HttpException,
  type ArgumentsHost,
  type HttpServer,
} from '@nestjs/common'
import { captureNodeException } from '@knowledgeops/observability'
import { describe, expect, it, vi } from 'vitest'

import { UnexpectedExceptionFilter } from '../src/observability/unexpected-exception.filter.js'

vi.mock('@knowledgeops/observability', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@knowledgeops/observability')>()),
  captureNodeException: vi.fn(),
}))

function fixture() {
  const response = {}
  const adapter = {
    isHeadersSent: vi.fn(() => false),
    reply: vi.fn(),
    end: vi.fn(),
  }
  const host = {
    getArgByIndex: <T>() => response as T,
    switchToHttp: () => ({
      getRequest: <T>() => ({ requestId: 'request-123' }) as T,
    }),
  } as unknown as ArgumentsHost
  const filter = new UnexpectedExceptionFilter(adapter as unknown as HttpServer)
  return { adapter, filter, host, response }
}

describe('UnexpectedExceptionFilter', () => {
  it('preserves a normal 4xx response without reporting a system error', () => {
    const { adapter, filter, host, response } = fixture()

    filter.catch(new BadRequestException('invalid input'), host)

    expect(captureNodeException).not.toHaveBeenCalled()
    expect(adapter.reply).toHaveBeenCalledWith(response, expect.anything(), 400)
  })

  it('reports 5xx and unknown exceptions with the request ID and preserves the response', () => {
    for (const [exception, status] of [
      [new HttpException('unavailable', 503), 503],
      [new Error('unexpected'), 500],
    ] as const) {
      const { adapter, filter, host, response } = fixture()

      filter.catch(exception, host)

      expect(captureNodeException).toHaveBeenCalledWith(exception, {
        service: 'api',
        requestId: 'request-123',
      })
      expect(adapter.reply).toHaveBeenCalledWith(response, expect.anything(), status)
    }
  })
})
