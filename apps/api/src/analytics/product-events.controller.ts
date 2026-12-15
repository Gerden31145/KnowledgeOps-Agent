import { Body, Controller, Inject, Post, Req, Res } from '@nestjs/common'
import type { ServerResponse } from 'node:http'
import type { ProductEventAcceptedResponse } from '@knowledgeops/contracts'

import type { AuthRequest } from '../identity/auth-http.js'
import { PublicRoute } from '../identity/auth.guard.js'
import { ProductEventsService } from './product-events.service.js'

@Controller('product-events')
export class ProductEventsController {
  constructor(@Inject(ProductEventsService) private readonly events: ProductEventsService) {}

  @PublicRoute()
  @Post()
  async create(
    @Req() request: AuthRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: ServerResponse,
  ): Promise<ProductEventAcceptedResponse> {
    const accepted = await this.events.accept(request, body)
    response.setHeader('Set-Cookie', accepted.anonymousCookie)
    return accepted.response
  }
}
