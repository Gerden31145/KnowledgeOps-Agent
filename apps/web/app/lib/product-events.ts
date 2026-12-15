import {
  productEventAcceptedResponseSchema,
  type ProductEventDevice,
  type SubmitProductEventInput,
} from '@knowledgeops/contracts'

import { apiUrl } from './knowledge-ops-api'

export function currentProductEventDevice(): ProductEventDevice {
  return window.innerWidth < 768 ? 'mobile' : 'desktop'
}

export function createProductEventsApi(baseUrl: string) {
  async function send(input: SubmitProductEventInput): Promise<boolean> {
    try {
      const response = await fetch(apiUrl(baseUrl, '/product-events'), {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
        keepalive: true,
        signal: AbortSignal.timeout(3_000),
      })
      if (!response.ok) return false
      const accepted = productEventAcceptedResponseSchema.parse(await response.json())
      return accepted.eventId === input.eventId
    } catch {
      return false
    }
  }

  return {
    goalFormViewed(
      attributes: Extract<SubmitProductEventInput, { eventName: 'goal_form_viewed' }>['attributes'],
    ) {
      return send({ eventId: crypto.randomUUID(), eventName: 'goal_form_viewed', attributes })
    },
    goalSubmitted(
      attributes: Extract<SubmitProductEventInput, { eventName: 'goal_submitted' }>['attributes'],
    ) {
      return send({ eventId: crypto.randomUUID(), eventName: 'goal_submitted', attributes })
    },
    courseContentViewed(taskId: string, device: ProductEventDevice) {
      return send({
        eventId: crypto.randomUUID(),
        eventName: 'course_content_viewed',
        taskId,
        attributes: { device },
      })
    },
  }
}
