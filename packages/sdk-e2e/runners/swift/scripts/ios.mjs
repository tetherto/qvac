#!/usr/bin/env node
// The Swift e2e app on iOS: on a simulator (`qvac-test run:local:swift-ios`), or with --device on
// a connected iPhone (`qvac-test run:local:swift-ios-device`).
//
//   ios.mjs prepare [--device]   build the app and install it
//   ios.mjs run [--device]       start the app on this run and follow its log until it reports done
//   ios.mjs build [--device]     build the app only
//   ios.mjs ipa [out]            build for iPhones and package the app for Device Farm
//                                (default build/consumers/swift-ios/consumer.ipa)
//
// Every build first generates the Swift client from this checkout's SDK.
//
// A device build signs automatically with the team in QVAC_IOS_TEAM_ID, or the one of this Mac's
// Apple Development certificate; with QVAC_IOS_PROVISIONING_PROFILE (CI) it signs manually, also
// with QVAC_IOS_CODE_SIGN_IDENTITY. QVAC_IOS_BUNDLE_ID sets the bundle id.
//
// `prepare` runs before the producer: its consumer-registration window is too short for a build.
// The app speaks MQTT itself, so `run` only points it at the broker, through the framework's env
// (QVAC_RUN_ID, QVAC_MQTT_BROKER_URL, ...). QVAC_IOS_SIMULATOR names the simulator (name or UDID);
// without it a booted iPhone is used, or the first available one is booted. QVAC_IOS_DEVICE names
// the iPhone (name or UDID), needed only when several are connected.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { networkInterfaces, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { bundleSdk } from '@qvac/sdk/commands'

const runnerRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const e2eRoot = path.resolve(runnerRoot, '..', '..')
const iosRoot = path.join(runnerRoot, 'ios')
const resourcesRoot = path.join(iosRoot, 'E2E')
const derivedData = path.join(iosRoot, 'build')
const doneLine = '👋 Consumer shutting down...'

const [command = 'prepare', ...flags] = process.argv.slice(2)
const device = flags.includes('--device') || command === 'ipa'

// CI builds under the React Native app's bundle id, which its provisioning profile names.
const bundleId = setting('QVAC_IOS_BUNDLE_ID', 'io.tether.qvac.e2e.swift')
const productName = 'QvacSwiftE2E'

function run(file, args, options = {}) {
  return execFileSync(file, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    ...options
  })
}

function setting(name, fallback) {
  const value = process.env[name]
  return value === undefined || value === '' ? fallback : value
}

/** The MQTT 5 session expiry range, checked the way the JS mobile and Kotlin builds check it. */
function sessionExpiry(raw) {
  if (raw === undefined) return undefined
  const seconds = Number(raw)
  if (!/^\d+$/.test(raw) || seconds < 1 || seconds > 4294967294) {
    throw new Error(`MQTT session expiry must be 1..4294967294 seconds, got "${raw}"`)
  }
  return seconds
}

function caFile(raw) {
  if (raw === undefined) return undefined
  const file = path.resolve(raw)
  if (!existsSync(file) || !statSync(file).isFile()) {
    throw new Error(`the MQTT CA file does not exist: ${file}`)
  }
  return readFileSync(file, 'utf8')
}

/** The run baked into the app; the launch environment overrides it on a simulator. */
function consumerConfig() {
  const expiry = setting(
    'QVAC_MQTT_SESSION_EXPIRY',
    process.env.GITHUB_ACTIONS === 'true' ? '7200' : undefined
  )
  return {
    runId: setting('E2E_RUN_ID', '*'),
    platform: setting('QVAC_TEST_PLATFORM', 'swift-ios'),
    mqtt: {
      protocol: setting('MQTT_PROTOCOL', 'ws'),
      host: setting('MQTT_HOST', 'localhost'),
      port: setting('MQTT_PORT', '8080'),
      path: setting('MQTT_PATH', '/mqtt'),
      username: setting('MQTT_USERNAME'),
      password: setting('MQTT_PASSWORD'),
      ca: caFile(setting('MQTT_CA_PATH')),
      rejectUnauthorized: true,
      sessionExpiryInterval: sessionExpiry(expiry)
    }
  }
}

/** The catalog, the resource table, the fixtures and the settings the app carries under E2E/. */
function stageResources() {
  rmSync(resourcesRoot, { recursive: true, force: true })
  mkdirSync(path.join(resourcesRoot, 'resources'), { recursive: true })
  execFileSync(
    'npm',
    ['run', '--silent', 'emit:catalog-json', '--', '--out', path.join(resourcesRoot, 'catalog')],
    {
      cwd: e2eRoot,
      stdio: 'inherit'
    }
  )
  for (const file of ['resource-table.json', 'platform-policy.json']) {
    cpSync(
      path.join(e2eRoot, 'catalog', 'resources', file),
      path.join(resourcesRoot, 'resources', file)
    )
  }
  cpSync(path.join(e2eRoot, 'assets'), path.join(resourcesRoot, 'fixtures'), { recursive: true })
  const { plugins, rpcServerProvider, ...worker } = JSON.parse(
    readFileSync(path.join(e2eRoot, 'fixtures', 'qvac.config.e2e.json'), 'utf8')
  )
  writeFileSync(
    path.join(resourcesRoot, 'worker-config.json'),
    `${JSON.stringify(worker, null, 2)}\n`
  )
  writeFileSync(
    path.join(resourcesRoot, 'consumer-config.json'),
    `${JSON.stringify(consumerConfig(), null, 2)}\n`
  )
}

async function build() {
  execFileSync('python3', [path.resolve(e2eRoot, '..', 'sdk-swift', 'scripts', 'generate.py')], {
    stdio: 'inherit'
  })
  const hosts = device
    ? ['ios-arm64']
    : [`ios-${process.arch === 'arm64' ? 'arm64' : 'x64'}-simulator`]
  const outputDir = path.join(iosRoot, 'QvacWorker')
  rmSync(outputDir, { recursive: true, force: true })
  // The bundle's npm install keeps the SDK copy install:build made and leaves package.json as is.
  const npmSettings = { npm_config_install_links: 'true', npm_config_save: 'false' }
  const previous = Object.fromEntries(
    Object.keys(npmSettings).map((key) => [key, process.env[key]])
  )
  Object.assign(process.env, npmSettings)
  let bundle
  try {
    bundle = await bundleSdk({
      projectRoot: e2eRoot,
      configPath: path.join(e2eRoot, 'fixtures', 'qvac.config.e2e.json'),
      target: 'bare-kit',
      language: 'swift',
      outputDir,
      hosts,
      installMissingPrebuilds: true,
      quiet: true
    })
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
  console.log(
    `Bundled the e2e worker for ${hosts.join(', ')} with ${bundle.addons.length} native addons`
  )
  stageResources()
  execFileSync(
    'xcodebuild',
    [
      '-project',
      path.join(iosRoot, 'QvacSwiftE2E.xcodeproj'),
      '-scheme',
      'QvacSwiftE2E',
      '-configuration',
      'Release',
      '-destination',
      device ? 'generic/platform=iOS' : 'generic/platform=iOS Simulator',
      '-derivedDataPath',
      derivedData,
      '-quiet',
      // Automatic signing creates or updates the development profile it needs.
      ...(device && !setting('QVAC_IOS_PROVISIONING_PROFILE') ? ['-allowProvisioningUpdates'] : []),
      'build',
      // The worker is bundled for this Mac's simulator architecture only.
      ...(device ? signing() : [`ARCHS=${process.arch === 'arm64' ? 'arm64' : 'x86_64'}`]),
      // The app target's own setting: a plain PRODUCT_BUNDLE_IDENTIFIER would apply to every
      // package target too.
      `QVAC_APP_BUNDLE_ID=${bundleId}`
    ],
    { stdio: 'inherit' }
  )
  return path.join(
    derivedData,
    'Build',
    'Products',
    device ? 'Release-iphoneos' : 'Release-iphonesimulator',
    `${productName}.app`
  )
}

/**
 * Manual signing for a device build when CI provides it (the Device Farm job's keychain and
 * provisioning profile); otherwise Xcode's automatic signing with this Mac's team.
 */
function signing() {
  const profile = setting('QVAC_IOS_PROVISIONING_PROFILE')
  if (profile) {
    return [
      'QVAC_APP_CODE_SIGN_STYLE=Manual',
      `QVAC_APP_TEAM_ID=${setting('QVAC_IOS_TEAM_ID', '')}`,
      `QVAC_APP_CODE_SIGN_IDENTITY=${setting('QVAC_IOS_CODE_SIGN_IDENTITY', 'Apple Distribution')}`,
      `QVAC_APP_PROVISIONING_PROFILE=${profile}`
    ]
  }
  const team = setting('QVAC_IOS_TEAM_ID', developmentTeam())
  if (!team) {
    throw new Error(
      'no Apple development team: set QVAC_IOS_TEAM_ID, or sign in to Xcode with an account that has one'
    )
  }
  return [`QVAC_APP_TEAM_ID=${team}`]
}

/** The team of this Mac's Apple Development certificate, as `run:local:ios` finds it. */
function developmentTeam() {
  const certificate = spawnSync(
    'security',
    ['find-certificate', '-a', '-c', 'Apple Development', '-p'],
    { encoding: 'utf8' }
  ).stdout
  if (!certificate) return undefined
  const subject = spawnSync('openssl', ['x509', '-subject', '-noout'], {
    input: certificate,
    encoding: 'utf8'
  }).stdout
  return /OU=([A-Z0-9]{10,})/.exec(subject ?? '')?.[1]
}

/** A device build as Device Farm takes it: the app under Payload/, zipped. */
async function ipa(output) {
  const app = await build()
  const staging = path.join(derivedData, 'ipa')
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(path.join(staging, 'Payload'), { recursive: true })
  run('ditto', [app, path.join(staging, 'Payload', path.basename(app))])
  mkdirSync(path.dirname(output), { recursive: true })
  rmSync(output, { force: true })
  run('ditto', [
    '-c',
    '-k',
    '--sequesterRsrc',
    '--keepParent',
    path.join(staging, 'Payload'),
    output
  ])
  return output
}

/** The simulator to use, booted. */
function simulator() {
  const { devices } = JSON.parse(run('xcrun', ['simctl', 'list', 'devices', 'available', '-j']))
  const all = Object.values(devices).flat()
  const wanted = process.env.QVAC_IOS_SIMULATOR
  const chosen = wanted
    ? all.find((entry) => entry.udid === wanted || entry.name === wanted)
    : (all.find((entry) => entry.state === 'Booted' && entry.name.startsWith('iPhone')) ??
      all.find((entry) => entry.name.startsWith('iPhone')))
  if (!chosen)
    throw new Error(wanted ? `no simulator named ${wanted}` : 'no iPhone simulator is available')
  if (chosen.state !== 'Booted') {
    console.log(`Booting ${chosen.name}...`)
    run('xcrun', ['simctl', 'bootstatus', chosen.udid, '-b'])
  }
  return chosen.udid
}

/**
 * The connected iPhone to use: QVAC_IOS_DEVICE (name or UDID), else the only one connected.
 * devicectl lists simulators too, so only physical devices count.
 */
function phone() {
  const listing = path.join(tmpdir(), `qvac-devicectl-${process.pid}.json`)
  run('xcrun', ['devicectl', 'list', 'devices', '--quiet', '--json-output', listing])
  const { result } = JSON.parse(readFileSync(listing, 'utf8'))
  rmSync(listing, { force: true })
  const phones = (result?.devices ?? [])
    .filter(
      (entry) =>
        entry.hardwareProperties?.platform === 'iOS' &&
        entry.hardwareProperties?.reality !== 'simulated'
    )
    .map((entry) => ({ name: entry.deviceProperties?.name, udid: entry.hardwareProperties?.udid }))
  const wanted = process.env.QVAC_IOS_DEVICE
  if (wanted) {
    const chosen = phones.find((entry) => entry.udid === wanted || entry.name === wanted)
    if (!chosen) throw new Error(`no connected iPhone named ${wanted}`)
    return chosen.udid
  }
  if (phones.length === 0) {
    throw new Error('no iPhone connected: connect one by USB and trust this Mac')
  }
  if (phones.length > 1) {
    throw new Error(
      `${phones.length} iPhones connected (${phones.map((entry) => entry.name).join(', ')}); set QVAC_IOS_DEVICE`
    )
  }
  return phones[0].udid
}

async function prepare() {
  const app = await build()
  if (device) {
    const udid = phone()
    run('xcrun', ['devicectl', 'device', 'install', 'app', '--device', udid, app], {
      stdio: ['ignore', 'inherit', 'inherit']
    })
    console.log(`Installed the Swift e2e app on iPhone ${udid}`)
    return
  }
  const udid = simulator()
  run('xcrun', ['simctl', 'install', udid, app])
  console.log(`Installed the Swift e2e app on simulator ${udid}`)
}

/**
 * The broker URL as an iPhone dials it. A simulator shares this Mac's network, but an iPhone has
 * no way back to localhost, so a broker on this Mac is reached at its LAN address.
 * Errors never print the URL: it may carry credentials.
 */
function phoneBrokerUrl() {
  const raw = process.env.QVAC_MQTT_BROKER_URL
  if (!raw) return undefined
  let url
  try {
    url = new URL(raw)
  } catch {
    throw new Error('QVAC_MQTT_BROKER_URL is not a valid URL')
  }
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return raw
  const lan = Object.values(networkInterfaces())
    .flat()
    .find((address) => address?.family === 'IPv4' && !address.internal)?.address
  if (!lan) throw new Error('this Mac has no LAN address the iPhone can reach the broker at')
  url.hostname = lan
  console.log(`📡 The iPhone reaches this Mac's broker at ${lan}`)
  return url.toString()
}

/** Launches the app on this run and follows its output until the consumer shuts down. */
function follow() {
  const udid = device ? phone() : simulator()
  const prefix = device ? 'DEVICECTL_CHILD_' : 'SIMCTL_CHILD_'
  const settings = {
    QVAC_RUN_ID: process.env.QVAC_RUN_ID,
    QVAC_TEST_PLATFORM: process.env.QVAC_TEST_PLATFORM,
    QVAC_MQTT_BROKER_URL: device ? phoneBrokerUrl() : process.env.QVAC_MQTT_BROKER_URL,
    QVAC_MQTT_USERNAME: process.env.QVAC_MQTT_USERNAME,
    QVAC_MQTT_PASSWORD: process.env.QVAC_MQTT_PASSWORD,
    QVAC_MQTT_SESSION_EXPIRY: process.env.QVAC_MQTT_SESSION_EXPIRY
  }
  const env = { ...process.env }
  for (const [name, value] of Object.entries(settings)) {
    if (value) env[`${prefix}${name}`] = value
  }
  // devicectl forwards catchable signals to the app it launched, so killing it stops the app too.
  const launch = device
    ? ['devicectl', 'device', 'process', 'launch', '--console', '--terminate-existing']
    : ['simctl', 'launch', '--console-pty', '--terminate-running-process']
  const child = spawn('xcrun', [...launch, ...(device ? ['--device', udid] : [udid]), bundleId], {
    env,
    stdio: ['ignore', 'pipe', 'inherit']
  })
  const terminate = () => {
    if (!device) spawn('xcrun', ['simctl', 'terminate', udid, bundleId], { stdio: 'ignore' })
    child.kill()
  }
  let pending = ''
  let done = false
  child.stdout.on('data', (chunk) => {
    pending += chunk.toString()
    const lines = pending.split('\n')
    pending = lines.pop()
    for (const line of lines) {
      const text = line.replace(/^QvacE2E: /, '')
      console.log(text)
      if (text.includes(doneLine) && !done) {
        done = true
        setTimeout(terminate, 2000)
      }
    }
  })
  child.on('exit', () => {
    if (!done) console.error('the app exited before the consumer shut down')
    process.exit(done ? 0 : 1)
  })
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      terminate()
      process.exit(1)
    })
  }
}

switch (command) {
  case 'build':
    console.log(await build())
    break
  case 'prepare':
    await prepare()
    break
  case 'run':
    follow()
    break
  case 'ipa':
    console.log(
      await ipa(
        path.resolve(
          flags.find((flag) => !flag.startsWith('--')) ?? 'build/consumers/swift-ios/consumer.ipa'
        )
      )
    )
    break
  default:
    console.error(`unknown command "${command}"; use prepare, run, build or ipa`)
    process.exit(1)
}
