import { readFileSync } from 'node:fs'

import type { Client, QueryResult, QueryResultRow } from 'pg'
import { z } from 'zod'

export const firstCohortReportNames = [
  'first_cohort_funnel',
  'generation_failures',
  'learning_activity_days',
  'model_usage_daily',
] as const

export type FirstCohortReportName = (typeof firstCohortReportNames)[number]

export interface FirstCohortReportOptions {
  userIds: string[]
  from: Date | null
  to: Date | null
}

export function readFirstCohortSql(name: string): string {
  if (![...firstCohortReportNames, 'cleanup-product-events'].includes(name as never)) {
    throw new Error('Unknown first-cohort SQL file')
  }
  return readFileSync(new URL(`./${name}.sql`, import.meta.url), 'utf8')
}

export async function queryFirstCohortResult(
  client: Client,
  name: FirstCohortReportName,
  options: FirstCohortReportOptions,
): Promise<QueryResult> {
  await client.query('BEGIN READ ONLY')
  try {
    await client.query("SET LOCAL statement_timeout = '15s'")
    const parameters =
      name === 'first_cohort_funnel'
        ? [options.userIds]
        : [options.userIds, options.from, options.to]
    return await client.query(readFirstCohortSql(name), parameters)
  } finally {
    await client.query('ROLLBACK')
  }
}

export async function queryFirstCohortReport(
  client: Client,
  name: FirstCohortReportName,
  options: FirstCohortReportOptions,
): Promise<QueryResultRow[]> {
  return (await queryFirstCohortResult(client, name, options)).rows
}

function csvValue(value: unknown): string {
  let text: string
  if (value === null || value === undefined) text = ''
  else if (value instanceof Date) text = value.toISOString()
  else if (typeof value === 'object') text = JSON.stringify(value)
  else text = String(value)
  if (/^[\s]*[=+\-@]/.test(text)) text = `'${text}`
  return `"${text.replaceAll('"', '""')}"`
}

export function firstCohortCsv(rows: QueryResultRow[], fields?: string[]): string {
  const columns = fields ?? [...new Set(rows.flatMap((row) => Object.keys(row)))]
  return `\uFEFF${[
    columns.map(csvValue).join(','),
    ...rows.map((row) => columns.map((column) => csvValue(row[column])).join(',')),
  ].join('\r\n')}\r\n`
}

export async function cleanupFirstCohortEvents(
  client: Client,
  options: { cutoff: Date; analysisEnded: Date | null; execute: boolean },
): Promise<{ deletedEventCount: number; deletedIdentityLinkCount: number }> {
  await client.query('BEGIN')
  try {
    await client.query("SET LOCAL statement_timeout = '15s'")
    const result = await client.query<{
      deletedEventCount: string
      deletedIdentityLinkCount: string
    }>(readFirstCohortSql('cleanup-product-events'), [options.cutoff, options.analysisEnded])
    if (options.execute) await client.query('COMMIT')
    else await client.query('ROLLBACK')
    return {
      deletedEventCount: Number(result.rows[0]?.deletedEventCount ?? 0),
      deletedIdentityLinkCount: Number(result.rows[0]?.deletedIdentityLinkCount ?? 0),
    }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  }
}

export function parseFirstCohortUserIds(value: string): string[] {
  return z
    .array(z.uuid())
    .min(1)
    .max(100)
    .parse([...new Set(value.split(',').map((id) => id.trim()))])
}

export function parseFirstCohortDate(value: string | undefined): Date | null {
  if (!value) return null
  const parsed = z.iso.datetime({ offset: true }).parse(value)
  const date = new Date(parsed)
  if (Number.isNaN(date.getTime())) throw new Error(`Invalid timestamp: ${value}`)
  return date
}
