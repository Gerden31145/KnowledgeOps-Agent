import { Client } from 'pg'

import { cleanupFirstCohortEvents, parseFirstCohortDate } from './first-cohort/report.js'

function argument(name: string): string | undefined {
  const prefix = `--${name}=`
  return process.argv
    .slice(2)
    .find((value) => value.startsWith(prefix))
    ?.slice(prefix.length)
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL
  if (!databaseUrl) throw new Error('DATABASE_URL is required')
  const execute = process.argv.includes('--execute')
  if (execute && argument('acknowledge-delete') !== 'product-events') {
    throw new Error('Execution requires --acknowledge-delete=product-events')
  }
  const cutoff = parseFirstCohortDate(argument('cutoff')) ?? new Date(Date.now() - 90 * 86_400_000)
  const analysisEnded = parseFirstCohortDate(argument('analysis-ended'))
  if (process.argv.some((value) => value.startsWith('--analysis-ended')) && !analysisEnded) {
    throw new Error('--analysis-ended requires an ISO timestamp')
  }
  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5_000 })
  await client.connect()
  try {
    const result = await cleanupFirstCohortEvents(client, { cutoff, analysisEnded, execute })
    console.log(
      `${execute ? 'Deleted' : 'Dry run; would delete'} ${result.deletedEventCount} events and ${result.deletedIdentityLinkCount} identity links`,
    )
  } finally {
    await client.end()
  }
}

await main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
