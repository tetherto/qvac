// Package-owned post-build observer for paired tests. The hosted Mac's job cleanup owns its lifetime.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(process.env.RUNNER_TEMP, 'ios-validation-capture')
mkdirSync(root, { recursive: true })
const variant = process.env.QVAC_IOS_VARIANT
if (!['baseline', 'candidate'].includes(variant)) throw new Error('Explicit app variant required')
const bucket = process.env.MODEL_S3_BUCKET
const prefix = `qvac-validation/ios-server/${process.env.GITHUB_RUN_ID}/${variant}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]
  )
let record = { status: 'failed', variant, run: process.env.GITHUB_RUN_ID }
try {
  const output = join(process.env.RUNNER_TEMP, 'build')
  let ipa
  for (let attempt = 0; attempt < 360; attempt++) {
    if (existsSync(output)) ipa = walk(output).find((f) => f.endsWith('.ipa'))
    if (ipa) {
      const size = statSync(ipa).size
      await sleep(5000)
      if (size > 0 && statSync(ipa).size === size) {
        try {
          execFileSync('unzip', ['-tq', ipa], { stdio: 'ignore' })
          break
        } catch {}
      }
    }
    ipa = undefined
    await sleep(5000)
  }
  if (!ipa) throw new Error('Signed IPA was not produced within the capture window')
  const extracted = join(root, 'extracted')
  mkdirSync(extracted)
  execFileSync('unzip', ['-q', ipa, '-d', extracted])
  const providers = { llama: [], server: [] }
  for (const file of walk(extracted)) {
    const format = execFileSync('file', ['-b', file], { encoding: 'utf8' })
    if (!format.includes('Mach-O')) continue
    const symbols = execFileSync('xcrun', ['nm', '-gU', file], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 32 * 1024 * 1024
    })
    if (/\b[TDBS] _llama_decode$/m.test(symbols))
      providers.llama.push(file.replace(extracted + '/', ''))
    if (/\b[TDBS] _qvac_fabric_server_run$/m.test(symbols))
      providers.server.push(file.replace(extracted + '/', ''))
  }
  if (providers.llama.length !== 1 || providers.server.length !== (variant === 'candidate' ? 1 : 0))
    throw new Error(
      'Final signed app has incorrect inference/service provider counts: ' +
        JSON.stringify(providers)
    )
  const sha256 = createHash('sha256').update(readFileSync(ipa)).digest('hex')
  execFileSync('aws', ['s3', 'cp', ipa, `s3://${bucket}/${prefix}.ipa`, '--only-show-errors'], {
    stdio: 'ignore'
  })
  record = {
    status: 'passed',
    variant,
    run: process.env.GITHUB_RUN_ID,
    sha256,
    bytes: statSync(ipa).size,
    providers
  }
} catch (error) {
  record.reason = error.message
}
const file = join(root, 'capture.json')
writeFileSync(file, JSON.stringify(record, null, 2) + '\n')
execFileSync('aws', ['s3', 'cp', file, `s3://${bucket}/${prefix}.json`, '--only-show-errors'], {
  stdio: 'ignore'
})
if (record.status !== 'passed') process.exitCode = 1
