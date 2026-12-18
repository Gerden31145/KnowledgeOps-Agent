import type { ErrorEvent } from '@sentry/node'
import { describe, expect, it } from 'vitest'

import { sanitizeSentryEvent } from '../src/sentry-privacy.js'

describe('Sentry event privacy', () => {
  it.each([
    ['worker', 'Error'],
    ['api', 'CourseGenerationFailure'],
    ['web', 'CourseGenerationFailure'],
  ])('strips course diagnostics for %s and %s', (service, type) => {
    const event = sanitizeSentryEvent({
      type: undefined,
      tags: { service, validationPath: 'private', errorCode: 'private', model: 'private' },
      exception: { values: [{ type }] },
    })
    expect(event.tags).toEqual({ service })
  })

  it('keeps release, user UUID, request ID and stack location without content or credentials', () => {
    const event: ErrorEvent = {
      type: undefined,
      release: 'a'.repeat(40),
      message: 'goal title and answer must not leave the process',
      request: {
        url: 'https://example.test/app/plan?goal=private-goal',
        headers: { cookie: 'session=secret' },
        data: { answer: 'private answer' },
      },
      breadcrumbs: [{ message: 'private question' }],
      contexts: { request: { goal: 'private goal' } },
      extra: { answer: 'private answer' },
      user: {
        id: '2359b0ab-c51e-40df-ac45-7e52e79c8380',
        username: 'github-user',
        ip_address: '127.0.0.1',
      },
      tags: { requestId: 'request-123', service: 'api', privateContext: 'private answer' },
      exception: {
        values: [
          {
            type: 'Error',
            value: 'private answer',
            mechanism: { type: 'generic', handled: true, data: { answer: 'private answer' } },
            stacktrace: {
              frames: [
                {
                  filename: 'app://course-exercise.js',
                  context_line: 'const answer = "private answer"',
                  pre_context: ['const goal = "private goal"'],
                  post_context: ['const question = "private question"'],
                  vars: { answer: 'private answer' },
                },
              ],
            },
          },
        ],
      },
    }

    const sanitized = sanitizeSentryEvent(event)
    const serialized = JSON.stringify(sanitized)

    expect(sanitized.release).toBe(event.release)
    expect(sanitized.user).toEqual({ id: '2359b0ab-c51e-40df-ac45-7e52e79c8380' })
    expect(sanitized.tags).toEqual({ requestId: 'request-123', service: 'api' })
    expect(sanitized.request).toBeUndefined()
    expect(sanitized.message).toBeUndefined()
    expect(sanitized.exception?.values?.[0]?.value).toBe('[Removed error message]')
    expect(sanitized.exception?.values?.[0]?.stacktrace?.frames?.[0]?.filename).toBe(
      'app://course-exercise.js',
    )
    expect(serialized).not.toContain('private')
    expect(serialized).not.toContain('secret')
    expect(serialized).not.toContain('github-user')
  })
})
