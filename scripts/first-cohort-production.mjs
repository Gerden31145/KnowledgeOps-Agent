import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { pathToFileURL } from 'node:url'
import { prepareCleanupDatabase } from './production-release.mjs'
import { releaseServices, validateRelease } from './release-record.mjs'

const stateRoot = '/var/lib/knowledgeops-delivery'
const outputDirectory = '/var/lib/knowledgeops-reports'

export function reportDockerArgs(image, environmentFile, cleanup, args) {
  const command = [
    'run',
    '--rm',
    '--init',
    '--pull',
    'never',
    '--read-only',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--network',
    'knowledgeops_default',
    '--env-file',
    environmentFile,
    '--volume',
    `${outputDirectory}:/output`,
  ]
  if (cleanup) command.push('--entrypoint', 'node')
  command.push(image)
  if (cleanup) command.push('/app/dist/first-cohort-cleanup.js')
  return [...command, ...args]
}

async function main() {
  assert.equal(process.platform, 'linux')
  assert.equal(process.getuid(), 0)
  const cleanup = process.argv[2] === '--cleanup'
  const args = process.argv.slice(cleanup ? 3 : 2)
  const current = JSON.parse(readFileSync(join(stateRoot, 'current.json'), 'utf8'))
  assert.equal(current.status, 'SUCCEEDED')
  const record = JSON.parse(readFileSync(join(current.kit, 'release.json'), 'utf8'))
  validateRelease(record)
  assert.ok(releaseServices(record).includes('report'), 'The active release has no report image')
  assert.equal(current.commit, record.commit)
  assert.deepEqual(current.images, record.images)
  let environmentFile = join(current.attempt, 'report.env')
  if (cleanup) {
    const source = parseEnv(readFileSync('/opt/knowledgeops-agent/.env', 'utf8'))
    const databaseUrl = prepareCleanupDatabase(source)
    environmentFile = join(current.attempt, 'cleanup.env')
    writeFileSync(environmentFile, `DATABASE_URL=${databaseUrl}\n`, { mode: 0o600 })
  }
  execFileSync(
    'docker',
    reportDockerArgs(record.images.report.reference, environmentFile, cleanup, args),
    { stdio: 'inherit', timeout: 120000 },
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
