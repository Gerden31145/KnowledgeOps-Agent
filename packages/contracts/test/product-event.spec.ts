import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { submitProductEventInputSchema } from '../src/index.js'

const eventId = randomUUID()
const goalForm = {
  eventId,
  eventName: 'goal_form_viewed',
  attributes: {
    device: 'desktop',
    entryRoute: '/app/plan',
    referrerOrigin: 'https://example.com',
    draftRestored: false,
  },
} as const

describe('product event browser contract', () => {
  it('accepts only the three browser facts and their whitelisted metadata', () => {
    expect(submitProductEventInputSchema.parse(goalForm)).toEqual(goalForm)
    expect(
      submitProductEventInputSchema.safeParse({ ...goalForm, eventName: 'plan_ready' }).success,
    ).toBe(false)
    expect(
      submitProductEventInputSchema.safeParse({
        ...goalForm,
        attributes: { ...goalForm.attributes, title: 'private learning goal' },
      }).success,
    ).toBe(false)
  })

  it('rejects full referrer URLs, cookies, arbitrary routes and oversized numeric metadata', () => {
    for (const attributes of [
      { ...goalForm.attributes, referrerOrigin: 'https://example.com/path?secret=value' },
      { ...goalForm.attributes, entryRoute: '/login?code=secret' },
      { ...goalForm.attributes, cookie: 'secret' },
    ]) {
      expect(submitProductEventInputSchema.safeParse({ ...goalForm, attributes }).success).toBe(
        false,
      )
    }
    expect(
      submitProductEventInputSchema.safeParse({
        eventId,
        eventName: 'goal_submitted',
        attributes: {
          device: 'mobile',
          titleLength: 161,
          currentLevelLength: 0,
          weeklyMinutes: 600,
        },
      }).success,
    ).toBe(false)
  })

  it('requires a task UUID for course reading and ignores no untrusted user or plan IDs', () => {
    const event = {
      eventId,
      eventName: 'course_content_viewed',
      taskId: randomUUID(),
      attributes: { device: 'desktop' },
    }
    expect(submitProductEventInputSchema.parse(event)).toEqual(event)
    expect(
      submitProductEventInputSchema.safeParse({
        ...event,
        userId: randomUUID(),
        planId: randomUUID(),
      }).success,
    ).toBe(false)
    expect(
      submitProductEventInputSchema.safeParse({ ...event, taskId: 'other-task' }).success,
    ).toBe(false)
  })
})
