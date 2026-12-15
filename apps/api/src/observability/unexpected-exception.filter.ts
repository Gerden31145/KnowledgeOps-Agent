import { HttpException, type ArgumentsHost, type HttpServer } from '@nestjs/common'
import { BaseExceptionFilter } from '@nestjs/core'
import { captureNodeException } from '@knowledgeops/observability'
import type { IncomingMessage } from 'node:http'

export class UnexpectedExceptionFilter extends BaseExceptionFilter<unknown> {
  constructor(applicationRef: HttpServer) {
    super(applicationRef)
  }

  override catch(exception: unknown, host: ArgumentsHost) {
    if (!(exception instanceof HttpException) || exception.getStatus() >= 500) {
      const request = host.switchToHttp().getRequest<IncomingMessage & { requestId?: string }>()
      captureNodeException(exception, { service: 'api', requestId: request.requestId })
    }

    super.catch(exception, host)
  }
}
