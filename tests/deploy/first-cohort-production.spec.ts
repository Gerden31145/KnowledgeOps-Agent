import { describe, expect, it } from 'vitest'

import { reportDockerArgs } from '../../scripts/first-cohort-production.mjs'

const image = 'ghcr.io/gerden31145/knowledgeops-agent/report@sha256:' + 'a'.repeat(64)

describe('V04 production one-shot report container', () => {
  it('uses only the report environment, internal network and restricted output mount', () => {
    const args = reportDockerArgs(image, '/restricted/report.env', false, ['--users=user-id'])
    expect(args).toContain('--read-only')
    expect(args).toContain('knowledgeops_default')
    expect(args).toContain('/var/lib/knowledgeops-reports:/output')
    expect(args.at(-1)).toBe('--users=user-id')
    expect(args.join(' ')).not.toContain('GITHUB')
    expect(args.join(' ')).not.toContain('OPENAI')
  })

  it('requires an explicit cleanup mode and separate environment file', () => {
    const args = reportDockerArgs(image, '/restricted/cleanup.env', true, [
      '--execute',
      '--acknowledge-delete=product-events',
    ])
    expect(args).toContain('--entrypoint')
    expect(args).toContain('/app/dist/first-cohort-cleanup.js')
    expect(args).toContain('/restricted/cleanup.env')
    expect(args.at(-1)).toBe('--acknowledge-delete=product-events')
  })
})
