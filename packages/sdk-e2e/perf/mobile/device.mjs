// One arm of the mobile perf check. `build` builds the perf app with the arm's SDK (in CI also the Device Farm test
// package and spec). `produce` drives the rounds over MQTT and writes <dir>/<arm>-<platform>.json.
// Usage: node perf/mobile/device.mjs build|produce --platform android|ios --arm baseline|candidate
//   [--baseline latest] [--dir perf-out/mobile] [--run-id <id>]
import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { mqttCerts } from '../../../sdk/ci/e2e.mjs'
import { waitForRunning } from '../../../sdk/ci/mobile.mjs'
import { candidateTarballs, npm, release, run, testSuiteTarball } from '../packages.mjs'
import { tests } from './app/test-definitions.js'
import { PINNED, REQUIRED, probeHash } from './key.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const e2e = resolve(here, '../..')
const {
  positionals: [phase],
  values: args
} = parseArgs({
  allowPositionals: true,
  options: {
    platform: { type: 'string' },
    arm: { type: 'string' },
    baseline: { type: 'string', default: 'latest' },
    dir: { type: 'string', default: 'perf-out/mobile' },
    'run-id': { type: 'string' }
  }
})
if (!['android', 'ios'].includes(args.platform) || !['baseline', 'candidate'].includes(args.arm))
  throw new Error('--platform android|ios and --arm baseline|candidate are required')
const dir = resolve(args.dir)
mkdirSync(dir, { recursive: true })
const { env } = process
// The app bakes in the run id the producer must match.
const runId =
  args['run-id'] ||
  (env.GITHUB_RUN_ID
    ? `sdk-perf-${args.platform}-${args.arm}-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT || 1}`
    : `sdk-perf-${args.platform}-${args.arm}-local`)
const testSuite = testSuiteTarball(dir)
const qvacTest = (argv, options) =>
  execFileSync('npx', ['--yes', '--package', testSuite, 'qvac-test', ...argv], {
    cwd: e2e,
    stdio: 'inherit',
    ...options
  })
const recordPath = join(dir, `${args.arm}-${args.platform}.json`)

// The SDK packed from this checkout, with @qvac/inference pointed at this checkout's too, so neither needs publishing.
function candidate() {
  const { inference, sdk } = candidateTarballs(dir)
  const unpacked = join(dir, 'sdk')
  rmSync(unpacked, { recursive: true, force: true })
  mkdirSync(unpacked)
  execFileSync('tar', ['-xzf', sdk, '-C', unpacked, '--strip-components', '1'])
  const manifest = join(unpacked, 'package.json')
  const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
  pkg.dependencies['@qvac/inference'] = `file:${inference}`
  writeFileSync(manifest, JSON.stringify(pkg, null, 2))
  return { version: pkg.version, dependencies: { '@qvac/sdk': `file:${unpacked}` } }
}

// The release, with the packages the rounds run as npm resolved them on its publish date.
function baseline() {
  const { version, published } = release(args.baseline)
  const tmp = mkdtempSync(join(dir, 'lock-'))
  writeFileSync(
    join(tmp, 'package.json'),
    JSON.stringify({ dependencies: { '@qvac/sdk': version } })
  )
  run(npm, ['install', '--package-lock-only', '--ignore-scripts', `--before=${published}`], tmp)
  const { packages } = JSON.parse(readFileSync(join(tmp, 'package-lock.json'), 'utf8'))
  rmSync(tmp, { recursive: true, force: true })
  const pins = PINNED.map((name) => [name, packages[`node_modules/${name}`]?.version]).filter(
    ([, v]) => v
  )
  // Unpinned, it would float to the newest release under the same version.
  const missing = REQUIRED.filter((name) => !pins.some(([n]) => n === name))
  if (missing.length)
    throw new Error(
      `@qvac/sdk@${version} as of ${published} has no top-level ${missing.join(', ')} to pin`
    )
  return { version, published, dependencies: Object.fromEntries([['@qvac/sdk', version], ...pins]) }
}

function build() {
  const arm = args.arm === 'candidate' ? candidate() : baseline()
  const ios = args.platform === 'ios'
  // IOS_SIGNING: the imported profile's UUID, its export method and the team, as sdk-e2e.yml passes them.
  const signing = (env.IOS_SIGNING || '').split(',')
  qvacTest(['build:consumer:' + args.platform, '--runId', runId, '--config', 'perf/mobile'], {
    env: {
      ...mqttCerts(env),
      QVAC_PERF_MOBILE_DEPENDENCIES: JSON.stringify({
        ...arm.dependencies,
        '@qvac/test-suite': `file:${testSuite}`
      }),
      ...(ios &&
        signing[0] && {
          QVAC_IOS_BUNDLE_ID: 'io.tether.test.qvac',
          QVAC_IOS_TEAM_ID: signing[2],
          QVAC_IOS_CODE_SIGN_IDENTITY: 'Apple Distribution',
          QVAC_IOS_PROVISIONING_PROFILE: signing[0],
          QVAC_IOS_EXPORT_METHOD: signing[1]
        })
    }
  })
  const ext = ios ? 'ipa' : 'apk'
  const built = join(here, 'build/consumers', args.platform, `consumer.${ext}`)
  if (!existsSync(built)) throw new Error(`${built} was not built`)
  const app = join(dir, `${args.arm}-${args.platform}.${ext}`)
  copyFileSync(built, app)
  writeFileSync(
    join(dir, `${args.arm}-${args.platform}.build.json`),
    JSON.stringify({
      runId,
      version: arm.version,
      published: arm.published,
      appBytes: statSync(app).size
    })
  )
  if (!env.GITHUB_OUTPUT) return console.log(`Built ${app} for run ${runId}`)
  // A stub test package: the device runs the app, and the producer drives it from the job.
  const tmp = mkdtempSync(join(env.RUNNER_TEMP || dir, 'sdk-perf-mobile-'))
  const stub = join(tmp, 'stub')
  mkdirSync(stub)
  writeFileSync(join(stub, 'package.json'), '{"name":"qvac-test-stub","version":"1.0.0"}\n')
  copyFileSync(join(e2e, 'device-farm/gen-junit.py'), join(stub, 'gen-junit.py'))
  execFileSync('zip', ['-r', join(tmp, 'qvac-test-stub.zip'), '.'], { cwd: stub, stdio: 'inherit' })
  // The spec keeps the device for the 60 minutes sdk-perf.yml gives the Device Farm job.
  const spec = join(tmp, `qvac-test-spec-${runId}.yml`)
  const template = readFileSync(join(e2e, `device-farm/test-spec-${args.platform}.yml`), 'utf8')
  if (!template.includes('DEVICEFARM_TIMEOUT:-5400'))
    throw new Error('the e2e test spec no longer defaults DEVICEFARM_TIMEOUT to 5400')
  writeFileSync(spec, template.replace('DEVICEFARM_TIMEOUT:-5400', 'DEVICEFARM_TIMEOUT:-3600'))
  appendFileSync(
    env.GITHUB_OUTPUT,
    [
      `app-path=${app}`,
      `app-type=${ios ? 'IOS_APP' : 'ANDROID_APP'}`,
      `app-name=${runId}.${ext}`,
      `test-package=${join(tmp, 'qvac-test-stub.zip')}`,
      `specs=${JSON.stringify([{ name: runId, file: spec }])}`,
      ''
    ].join('\n')
  )
}

// The producer's report: each round's timings from its assertedValue and the app's peak memory during it.
function extract(reports) {
  const file = readdirSync(reports).find((f) => /^results-.*\.json$/.test(f))
  if (!file) throw new Error(`no results in ${reports}`)
  const report = JSON.parse(readFileSync(join(reports, file), 'utf8'))
  // PSS on Android and footprint on iOS; USS when the Android sampler has no PSS. A round with no sample has none.
  const memory = ['smaps_rollup.pss', 'task_vm_info.physFootprint', 'smaps_rollup.uss']
    .map((metric) => (report.memory ?? []).find((m) => m.metric === metric))
    .find(Boolean)
  const peak = (testId) => memory?.perTest.find((t) => t.testId === testId)?.peakKb || undefined
  const rounds = report.tests
    .filter((t) => t.outcome === 'success' && t.assertedValue)
    .map((t) => ({ ...t.assertedValue, peakMemoryMb: peak(t.testId) && peak(t.testId) / 1024 }))
  const built = JSON.parse(
    readFileSync(join(dir, `${args.arm}-${args.platform}.build.json`), 'utf8')
  )
  return {
    arm: args.arm,
    platform: args.platform,
    version: built.version,
    probe: probeHash(),
    appBytes: built.appBytes,
    device: rounds[0]?.device,
    coldMs: rounds[0]?.coldMs,
    memoryMetric: memory?.metric,
    // Every round the catalog expects: a session that died mid-run leaves its later rounds out of the report.
    failed: tests
      .map((t) => t.testId)
      .filter((id) => !report.tests.some((t) => t.testId === id && t.outcome === 'success')),
    rounds: rounds.map(({ round, result, peakMemoryMb }) => ({ round, peakMemoryMb, ...result }))
  }
}

async function produce() {
  const arns = JSON.parse(env.RUN_ARNS || '[]')
  if (arns.length) await waitForRunning(arns)
  const reports = join(dir, `${args.arm}-${args.platform}-reports`)
  rmSync(reports, { recursive: true, force: true })
  let failure
  try {
    qvacTest(
      [
        'run:producer',
        '--runId',
        runId,
        '--consumer-timeout',
        '1200',
        '--config',
        'perf/mobile',
        `--report-dir=${reports}`
      ],
      { env: mqttCerts(env), timeout: 60 * 60000 }
    )
  } catch (err) {
    failure = err
  }
  // A producer that failed before any result leaves no report: its own error is the one to show.
  let record
  try {
    record = extract(reports)
  } catch (err) {
    if (!failure) throw err
  }
  if (record) writeFileSync(recordPath, JSON.stringify(record, null, 2))
  if (failure) throw failure
  if (record.failed.length) throw new Error(`failed rounds: ${record.failed.join(', ')}`)
}

if (phase === 'build') build()
else if (phase === 'produce') await produce()
else throw new Error(`unknown phase ${phase}; expected build or produce`)
