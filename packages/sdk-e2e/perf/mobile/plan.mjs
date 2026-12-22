// Plans a night's mobile Device Farm runs: the candidate on each platform, and the baseline where no stored
// measurement of the same release and measuring code exists. Deletes the stored files it does not reuse.
// Usage: node perf/mobile/plan.mjs [--baseline latest] [--stored dir] [--platforms android,ios]; prints the rows as JSON.
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { release } from '../packages.mjs'
import { ROUNDS } from './app/test-definitions.js'
import { probeHash } from './key.mjs'

const { values: args } = parseArgs({
  options: {
    baseline: { type: 'string', default: 'latest' },
    stored: { type: 'string', default: 'stored' },
    platforms: { type: 'string', default: 'android,ios' }
  }
})
const { version } = release(args.baseline)
const probe = probeHash()
const rows = []
for (const platform of args.platforms.split(',').filter(Boolean)) {
  rows.push({ platform, arm: 'candidate' })
  const file = join(resolve(args.stored), `baseline-${platform}.json`)
  const stored = existsSync(file) && JSON.parse(readFileSync(file, 'utf8'))
  const complete = stored && !stored.failed.length && stored.rounds.length === ROUNDS
  if (complete && stored.version === version && stored.probe === probe) continue
  rmSync(file, { force: true })
  rows.push({ platform, arm: 'baseline' })
}
console.log(JSON.stringify(rows))
