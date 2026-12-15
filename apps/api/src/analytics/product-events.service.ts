import { BadRequestException, HttpException, Injectable, NotFoundException } from '@nestjs/common'
import {
  submitProductEventInputSchema,
  type ProductEventAcceptedResponse,
} from '@knowledgeops/contracts'
import { linkAnalyticsIdentity, recordProductEvent } from '@knowledgeops/database'

import type { ApiEnvironment } from '../config/environment.js'
import type { DatabaseService } from '../database/database.service.js'
import type { AuthRequest } from '../identity/auth-http.js'
import { AuthService } from '../identity/auth.service.js'

@Injectable()
export class ProductEventsService {
  private readonly writesByAddress = new Map<string, { count: number; expiresAt: number }>()

  constructor(
    private readonly database: DatabaseService,
    private readonly auth: AuthService,
    private readonly environment: ApiEnvironment,
  ) {}

  async accept(
    request: AuthRequest,
    body: unknown,
  ): Promise<{ response: ProductEventAcceptedResponse; anonymousCookie: string }> {
    this.checkLimit(request.socket.remoteAddress ?? 'unknown')
    const parsed = submitProductEventInputSchema.safeParse(body)
    if (!parsed.success)
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Product event does not match the allowed schema',
      })
    const input = parsed.data
    const user =
      input.eventName === 'course_content_viewed'
        ? await this.auth.requireUser(request)
        : await this.auth.optionalUser(request)
    let anonymous = this.auth.anonymousIdentity(request)

    const response = await this.database.client.$transaction(async (tx) => {
      if (user) {
        const linked = await linkAnalyticsIdentity(tx, anonymous.anonymousId, user.id)
        if (!linked) anonymous = this.auth.freshAnonymousIdentity()
      }
      let planId: string | undefined
      let taskId: string | undefined
      let deduplicationKey: string | undefined
      if (input.eventName === 'course_content_viewed') {
        const task = await tx.task.findFirst({
          where: {
            id: input.taskId,
            type: 'COURSE',
            course: { status: 'READY' },
            stage: { plan: { goal: { userId: user!.id } } },
          },
          select: { id: true, stage: { select: { planId: true } } },
        })
        if (!task) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Course not found' })
        planId = task.stage.planId
        taskId = task.id
        deduplicationKey = `course-content-viewed:${user!.id}:${task.id}`
      } else if (input.eventName === 'goal_form_viewed') {
        deduplicationKey = `goal-form-viewed:${anonymous.anonymousId}`
      }
      await recordProductEvent(tx, {
        id: input.eventId,
        eventName: input.eventName,
        anonymousId: anonymous.anonymousId,
        ...(user ? { userId: user.id } : {}),
        ...(planId ? { planId } : {}),
        ...(taskId ? { taskId } : {}),
        appVersion: this.environment.APP_VERSION,
        ...(deduplicationKey ? { deduplicationKey } : {}),
        attributes: input.attributes,
      })
      return { eventId: input.eventId }
    })
    return { response, anonymousCookie: anonymous.cookie }
  }

  private checkLimit(address: string): void {
    const now = Date.now()
    for (const [key, value] of this.writesByAddress) {
      if (value.expiresAt <= now) this.writesByAddress.delete(key)
    }
    const limit = this.writesByAddress.get(address) ?? { count: 0, expiresAt: now + 60_000 }
    if (limit.count >= 60 || this.writesByAddress.size >= 2_000) {
      throw new HttpException(
        { code: 'RATE_LIMITED', message: 'Too many product events; try again later' },
        429,
      )
    }
    limit.count += 1
    this.writesByAddress.set(address, limit)
  }
}
