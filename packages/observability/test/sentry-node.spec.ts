import * as Sentry from '@sentry/node'
import type { NodeOptions } from '@sentry/node'
import { afterEach, describe, expect, it } from 'vitest'

import { captureNodeException, initNodeSentry } from '../src/sentry-node.js'

afterEach(async () => {
  await Sentry.close()
})

describe('Node Sentry initialization', () => {
  it('stays disabled without a DSN', () => {
    expect(initNodeSentry({ environment: 'test', release: 'development', service: 'api' })).toBe(
      false,
    )
  })

  it('captures a sanitized exception through an injected local transport', async () => {
    const envelopes: unknown[] = []
    const transport: NodeOptions['transport'] = () => ({
      send: async (envelope) => {
        envelopes.push(envelope)
        return {}
      },
      flush: async () => true,
    })
    const initialized = initNodeSentry({
      dsn: 'https://public@o0.ingest.sentry.io/1',
      environment: 'test',
      release: 'a'.repeat(40),
      service: 'api',
      transport,
    })

    captureNodeException(new Error('private answer'), {
      service: 'api',
      requestId: 'request-123',
    })
    await Sentry.flush(1_000)

    expect(initialized).toBe(true)
    expect(envelopes).toHaveLength(1)
    expect(JSON.stringify(envelopes[0])).toContain('request-123')
    expect(JSON.stringify(envelopes[0])).not.toContain('private answer')
  })

  it('does not block the caller when the Sentry transport fails', async () => {
    initNodeSentry({
      dsn: 'https://public@o0.ingest.sentry.io/1',
      environment: 'test',
      release: 'a'.repeat(40),
      service: 'worker',
      transport: () => ({
        send: async () => {
          throw new Error('offline')
        },
        flush: async () => false,
      }),
    })

    expect(() => captureNodeException(new Error('unexpected'), { service: 'worker' })).not.toThrow()
    await expect(Sentry.flush(10)).resolves.toBe(false)
  })
})
