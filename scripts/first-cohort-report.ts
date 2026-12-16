import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { Client } from 'pg'

import {
  firstCohortCsv,
  firstCohortReportNames,
  parseFirstCohortDate,
  parseFirstCohortUserIds,
  queryFirstCohortResult,
  type FirstCohortReportName,
} from './first-cohort/report.js'

function argument(name: string): string | undefined {
  const prefix = `--${name}=`
  return process.argv
    .slice(2)
    .find((value) => value.startsWith(prefix))
    ?.slice(prefix.length)
}

async function main() {
  const checkOnly = process.argv.includes('--check')
  const requested = argument('report') ?? 'all'
  if (requested !== 'all' && !firstCohortReportNames.includes(requested as FirstCohortReportName)) {
    throw new Error(`--report must be all or one of: ${firstCohortReportNames.join(', ')}`)
  }
  const users = argument('users')
  if (!checkOnly && !users) throw new Error('--users=<uuid[,uuid...]> is required')
  const userIds = users ? parseFirstCohortUserIds(users) : []
  const from = parseFirstCohortDate(argument('from'))
  const to = parseFirstCohortDate(argument('to'))
  if (from && to && from >= to) throw new Error('--from must be earlier than --to')
  const databaseUrl = process.env.DATABASE_URL
  if (!databaseUrl) throw new Error('DATABASE_URL is required')
  const outputDirectory = resolve(argument('output-dir') ?? 'test-results/first-cohort')
  const reports =
    requested === 'all' ? firstCohortReportNames : [requested as FirstCohortReportName]
  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5_000 })

  await client.connect()
  try {
    if (process.env.REQUIRE_READ_ONLY === 'true') {
      const result = await client.query<{ transaction_read_only: string }>(
        'SHOW transaction_read_only',
      )
      if (result.rows[0]?.transaction_read_only !== 'on') {
        throw new Error('DATABASE_URL must use a role with default_transaction_read_only enabled')
      }
    }
    if (checkOnly) {
      console.log('first-cohort-report-database-ready')
      return
    }
    await mkdir(outputDirectory, { recursive: true })
    const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-')
    for (const report of reports) {
      const result = await queryFirstCohortResult(client, report, { userIds, from, to })
      const fields = result.fields.map((field) => field.name)
      const output = resolve(outputDirectory, `${report}-${stamp}.csv`)
      await writeFile(output, firstCohortCsv(result.rows, fields), { encoding: 'utf8', flag: 'wx' })
      console.log(`${report}: ${result.rows.length} rows -> ${output}`)
    }
  } finally {
    await client.end()
  }
}

await main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
