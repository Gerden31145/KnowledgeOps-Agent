import { afterEach, describe, expect, it, vi } from 'vitest'

import { createProductEventsApi } from '../app/lib/product-events.js'

describe('product event browser delivery', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('sends only contract metadata and accepts the matching persisted event ID', async () => {
    const taskId = crypto.randomUUID()
    const fetchMock = vi.fn().mockImplementation(async (_url, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      return Response.json({ eventId: body.eventId })
    })
    vi.stubGlobal('fetch', fetchMock)
    const events = createProductEventsApi('http://127.0.0.1:4000/api')

    await expect(events.courseContentViewed(taskId, 'desktop')).resolves.toBe(true)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toEqual(new URL('http://127.0.0.1:4000/api/product-events'))
    expect(init).toMatchObject({ credentials: 'include', keepalive: true, method: 'POST' })
    expect(JSON.parse(String(init.body))).toEqual({
      eventId: expect.any(String),
      eventName: 'course_content_viewed',
      taskId,
      attributes: { device: 'desktop' },
    })
  })

  it.each(['network', 'http', 'invalid-response'])(
    'turns %s failure into a non-blocking false result',
    async (kind) => {
      const fetchMock = vi.fn()
      if (kind === 'network') fetchMock.mockRejectedValue(new Error('offline'))
      if (kind === 'http') fetchMock.mockResolvedValue(new Response(null, { status: 503 }))
      if (kind === 'invalid-response')
        fetchMock.mockResolvedValue(Response.json({ eventId: 'bad' }))
      vi.stubGlobal('fetch', fetchMock)
      const events = createProductEventsApi('http://127.0.0.1:4000')

      await expect(
        events.goalSubmitted({
          device: 'mobile',
          titleLength: 12,
          currentLevelLength: 20,
          weeklyMinutes: 600,
        }),
      ).resolves.toBe(false)
    },
  )
})
