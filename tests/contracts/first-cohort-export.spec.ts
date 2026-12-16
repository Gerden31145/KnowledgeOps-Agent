import { describe, expect, it } from 'vitest'

import {
  firstCohortCsv,
  parseFirstCohortDate,
  parseFirstCohortUserIds,
} from '../../scripts/first-cohort/report.js'

describe('V04 first-cohort CSV export', () => {
  it('preserves timestamps, JSON metadata and null unknown values', () => {
    const csv = firstCohortCsv([
      { userId: 'user,1', occurredAt: new Date('2026-12-01T00:00:00.000Z'), cost: null },
      { userId: 'user"2', occurredAt: null, cost: 20n, warnings: ['MODEL_USAGE_UNKNOWN'] },
    ])

    expect(csv).toContain('"user,1","2026-12-01T00:00:00.000Z",""')
    expect(csv).toContain('"user""2","","20","[""MODEL_USAGE_UNKNOWN""]"')
    expect(csv.startsWith('\uFEFF')).toBe(true)
  })

  it('keeps database column names when a report has no rows', () => {
    expect(firstCohortCsv([], ['userId', 'totalTokens'])).toBe('\uFEFF"userId","totalTokens"\r\n')
  })

  it('neutralizes spreadsheet formulas without changing ordinary identifiers', () => {
    const csv = firstCohortCsv([{ safe: 'plan-1', unsafe: '=HYPERLINK("https://invalid")' }])
    expect(csv).toContain('"plan-1"')
    expect(csv).toContain('"\'=HYPERLINK(""https://invalid"")"')
  })

  it('validates UUID sets and explicit time boundaries', () => {
    const id = '8d82b0c1-cab8-4c55-909b-91f0c8279111'
    expect(parseFirstCohortUserIds(`${id}, ${id}`)).toEqual([id])
    expect(() => parseFirstCohortUserIds('not-a-uuid')).toThrow()
    expect(parseFirstCohortDate('2026-12-01T00:00:00+08:00')?.toISOString()).toBe(
      '2026-11-30T16:00:00.000Z',
    )
  })
})
