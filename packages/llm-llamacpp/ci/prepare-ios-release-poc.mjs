// Isolated validation branch only: build the signed test app from a real local-registry consumer.
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  appendFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  SLICE_DEFINITIONS,
  stageSlice,
  buildCrossBuiltPeers
} from '../../../scripts/ci/slice-platform-packages.mjs'

const addon = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const root = resolve(addon, '../..')
const work = join(process.env.RUNNER_TEMP, 'ios-poc-release')
const json = (p) => JSON.parse(readFileSync(p, 'utf8'))
const write = (p, value) => writeFileSync(p, JSON.stringify(value, null, 2) + '\n')
const hash = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
const run = (cmd, args, cwd = work, env = process.env) =>
  execFileSync(cmd, args, { cwd, env, stdio: 'inherit' })
if (process.platform !== 'darwin') throw new Error('The release validation must run on macOS')
if (existsSync(work)) throw new Error('Refusing to overwrite prior release evidence')
mkdirSync(work, { recursive: true })
// Preserve the normal model staging and unchanged mobile integration suite.
run('node', [join(addon, 'ci/prepare-mobile.mjs')], addon)
const event = json(process.env.GITHUB_EVENT_PATH)
const runId = event.inputs?.dependency_prebuild_run_id || event.inputs?.prebuild_run_id
if (!/^[1-9][0-9]*$/.test(runId || '') || !process.env.GITHUB_TOKEN)
  throw new Error('Explicit provider run and actions token required')
const api = `https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}`
const headers = {
  Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
  Accept: 'application/vnd.github+json'
}
const response = await fetch(`${api}/actions/runs/${runId}/artifacts?per_page=100`, { headers })
if (!response.ok) throw new Error('Cannot read provider artifact metadata: ' + response.status)
const artifact = (await response.json()).artifacts
  .filter((a) => a.name === 'prebuilds-fabric' && !a.expired)
  .sort((a, b) => b.id - a.id)[0]
if (!artifact) throw new Error('No live prebuilds-fabric artifact in the explicit run')
const data = await fetch(`${api}/actions/artifacts/${artifact.id}/zip`, { headers })
if (!data.ok) throw new Error('Cannot download provider artifact: ' + data.status)
const zip = join(work, 'fabric.zip')
writeFileSync(zip, Buffer.from(await data.arrayBuffer()))
const fabric = join(work, 'fabric')
mkdirSync(fabric)
run('unzip', ['-q', zip, '-d', join(fabric, 'prebuilds')])
for (const host of ['ios-arm64', 'ios-arm64-simulator', 'ios-x64-simulator']) {
  const evidence = json(join(fabric, 'prebuilds', host, 'server-poc-validation.json'))
  if (
    evidence.status !== 'passed' ||
    evidence.fabricCommit !== 'ebe571192c5ef14b754f1f74c89fa98b3390cb9d'
  )
    throw new Error('Wrong Fabric service evidence')
}
let deviceInventory
try {
  const listed = JSON.parse(
    execFileSync(
      'aws',
      ['devicefarm', 'list-device-instances', '--region', 'us-west-2', '--output', 'json'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    )
  )
  const instances = listed.deviceInstances || []
  deviceInventory = {
    status: 'read',
    instances: instances.length,
    iphoneModels: [
      ...new Set(instances.map((i) => i.device?.model).filter((m) => m?.includes('iPhone')))
    ]
  }
} catch {
  deviceInventory = { status: 'private instance inventory unavailable to the CI role' }
}
console.log('IOS_DEVICE_INVENTORY ' + JSON.stringify(deviceInventory))
const version =
  '0.36.1-poc.ios.' +
  execFileSync('git', ['rev-parse', '--short=9', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
const llmVersion = version.replace(/^0\.36\.1/, '0.77.0')
const definition = SLICE_DEFINITIONS.find((d) => d.suffix === 'ios')
const manifest = json(join(root, 'packages/fabric/package.json'))
manifest.version = version
manifest.optionalDependencies = {}
const androidDefinition = SLICE_DEFINITIONS.find((d) => d.suffix === 'android-arm64')
Object.assign(manifest, buildCrossBuiltPeers(manifest, [definition, androidDefinition]))
write(join(fabric, 'package.json'), manifest)
for (const file of ['binding.js', 'addon-unavailable.js', 'LICENSE', 'NOTICE'])
  cpSync(join(root, 'packages/fabric', file), join(fabric, file))
const platforms = join(work, 'platforms')
mkdirSync(platforms)
// The framework also generates an Android JS bundle. Supply a genuine released
// Android carrier for that unexecuted bundle, explicitly outside iOS service validation.
const androidReference = join(work, 'android-reference')
mkdirSync(androidReference)
const androidPack = JSON.parse(
  execFileSync(
    'npm',
    [
      'pack',
      '@qvac/fabric-android-arm64@0.36.1',
      '--ignore-scripts',
      '--json',
      '--pack-destination',
      androidReference
    ],
    { cwd: work, encoding: 'utf8' }
  )
)[0]
run('tar', ['-xzf', join(androidReference, androidPack.filename), '-C', androidReference])
cpSync(
  join(androidReference, 'package/prebuilds/android-arm64'),
  join(fabric, 'prebuilds/android-arm64'),
  { recursive: true }
)
const androidPlatform = stageSlice(androidDefinition, {
  metaManifest: manifest,
  workdir: fabric,
  outDir: platforms,
  prebuildsDir: join(fabric, 'prebuilds')
})
const platform = stageSlice(definition, {
  metaManifest: manifest,
  workdir: fabric,
  outDir: platforms,
  prebuildsDir: join(fabric, 'prebuilds')
})
const llm = join(work, 'llm')
cpSync(addon, llm, {
  recursive: true,
  filter: (source) =>
    !['node_modules', 'build', 'models', 'results', '.cache', 'dist'].some((d) =>
      source.split('/').includes(d)
    ) && !source.endsWith('.gguf')
})
const pkg = json(join(llm, 'package.json'))
pkg.version = llmVersion
pkg.dependencies['@qvac/fabric'] = version
pkg.optionalDependencies = {}
pkg.peerDependencies = { '@qvac/fabric-ios': version }
pkg.peerDependenciesMeta = { '@qvac/fabric-ios': { optional: true } }
// The mobile app builder runs npm install in this package before packing it.
pkg.devDependencies['@qvac/fabric-ios'] = version
delete pkg.devDependencies['@qvac/fabric-android-arm64']
write(join(llm, 'package.json'), pkg)
const tools = join(work, 'tools')
mkdirSync(tools)
write(join(tools, 'package.json'), { private: true })
run(
  'npm',
  ['install', '--ignore-scripts', '--save-exact', 'verdaccio@7.1.1', '--no-audit', '--no-fund'],
  tools
)
const registry = 'http://127.0.0.1:4899/'
const config = join(work, 'verdaccio.yaml')
writeFileSync(
  config,
  `storage: ${join(work, 'storage')}\nmax_body_size: 512mb\nauth:\n  htpasswd:\n    file: ${join(work, 'htpasswd')}\nuplinks:\n  npmjs:\n    url: https://registry.npmjs.org/\npackages:\n  '@qvac/*':\n    access: $all\n    publish: $authenticated\n    proxy: npmjs\n  '**':\n    access: $all\n    proxy: npmjs\nlog:\n  type: stdout\n  format: pretty\n  level: warn\n`
)
const log = openSync(join(work, 'verdaccio.log'), 'w')
const child = spawn(
  process.execPath,
  [
    join(tools, 'node_modules/verdaccio/bin/verdaccio'),
    '--config',
    config,
    '--listen',
    '127.0.0.1:4899'
  ],
  { detached: true, stdio: ['ignore', log, log] }
)
child.unref()
// Bound the registry's lifetime even if a subsequent app-build step fails. The hosted Mac is ephemeral too.
const guardian = spawn(
  process.execPath,
  ['-e', `setTimeout(()=>{try{process.kill(${child.pid},'SIGTERM')}catch{}},30*60*1000)`],
  { detached: true, stdio: 'ignore' }
)
guardian.unref()
for (let attempt = 0; ; attempt++) {
  try {
    if ((await fetch(registry + '-/ping')).ok) break
  } catch {}
  if (attempt === 60) throw new Error('Loopback registry failed to start')
  await new Promise((r) => setTimeout(r, 1000))
}
const registration = await fetch(registry + '-/user/org.couchdb.user:ios-poc-validation', {
  method: 'PUT',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: 'ios-poc-validation', password: randomBytes(24).toString('hex') })
})
const token = (await registration.json()).token
if (!registration.ok || !token) throw new Error('Loopback authentication failed')
const auth = join(work, 'publish.npmrc')
writeFileSync(auth, `registry=${registry}\n//127.0.0.1:4899/:_authToken=${token}\n`, {
  mode: 0o600
})
const env = {
  ...process.env,
  NPM_CONFIG_USERCONFIG: auth,
  NPM_CONFIG_CACHE: join(work, 'publish-cache')
}
const tarballs = join(work, 'tarballs')
mkdirSync(tarballs)
for (const dir of [platform, androidPlatform, fabric, llm]) {
  const packed = JSON.parse(
    execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', tarballs], {
      cwd: dir,
      env,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024
    })
  )[0]
  run(
    'npm',
    [
      'publish',
      join(tarballs, packed.filename),
      '--registry',
      registry,
      '--tag',
      'poc',
      '--ignore-scripts',
      '--no-audit'
    ],
    work,
    env
  )
}
const consumer = join(work, 'consumer')
mkdirSync(consumer)
write(join(consumer, 'package.json'), {
  name: 'ios-poc-consumer',
  version: '1.0.0',
  private: true,
  dependencies: {
    '@qvac/llm-llamacpp': llmVersion,
    '@qvac/fabric': version,
    '@qvac/fabric-ios': version,
    '@qvac/fabric-android-arm64': version,
    brittle: '3.19.1'
  },
  overrides: { 'bare-type': '1.4.0' }
})
writeFileSync(
  join(consumer, '.npmrc'),
  `registry=${registry}\ncache=${join(work, 'consumer-cache')}\naudit=false\nfund=false\n`
)
run('npm', ['install', '--ignore-scripts'], consumer, {
  ...process.env,
  NPM_CONFIG_USERCONFIG: join(consumer, '.npmrc'),
  NPM_CONFIG_CACHE: join(work, 'consumer-cache')
})
const lock = json(join(consumer, 'package-lock.json'))
const packages = [
  { name: '@qvac/fabric-android-arm64', version, from: androidPlatform },
  { name: '@qvac/llm-llamacpp', version: llmVersion, from: llm },
  { name: '@qvac/fabric', version, from: fabric },
  { name: '@qvac/fabric-ios', version, from: platform }
]
for (const p of packages) {
  const path = join(consumer, 'node_modules', p.name)
  const entry = lock.packages['node_modules/' + p.name]
  if (
    entry?.version !== p.version ||
    !entry.resolved.startsWith(registry) ||
    lstatSync(path).isSymbolicLink() ||
    !realpathSync(path).startsWith(consumer + '/')
  )
    throw new Error('Wrong installed package provenance: ' + p.name)
}
const hashes = []
for (const [name, staged, nativeFile] of [
  ['@qvac/llm-llamacpp', llm, 'qvac__llm-llamacpp.bare'],
  ['@qvac/fabric-ios', platform, 'qvac__fabric-ios.bare']
]) {
  for (const host of definition.hosts) {
    const file = join('prebuilds', host, nativeFile)
    const actual = hash(join(consumer, 'node_modules', name, file))
    if (actual !== hash(join(staged, file))) throw new Error('Native payload changed: ' + file)
    hashes.push({ name, file, sha256: actual })
  }
}
const installed = join(consumer, 'node_modules/@qvac/llm-llamacpp')
// Tests and media are validation fixtures, staged beside the installed runtime.
for (const directory of ['test', 'media']) {
  cpSync(join(addon, directory), join(installed, directory), {
    recursive: true,
    filter: (source) => !source.endsWith('.gguf')
  })
}

writeFileSync(
  join(installed, '.npmrc'),
  `registry=${registry}\ncache=${join(work, 'consumer-cache')}\naudit=false\nfund=false\n`
)
write(join(work, 'release-validation.json'), {
  status: 'passed',
  deviceInventory,
  platform: 'macOS to signed iOS app',
  registry: 'loopback only',
  androidBundleOnly:
    'Genuine published @qvac/fabric-android-arm64@0.36.1 payload; not executed or counted as iOS service coverage',
  fabricRun: runId,
  packages: packages.map(({ name, version }) => ({ name, version })),
  nativePayloads: hashes,
  workdir: installed
})
appendFileSync(process.env.GITHUB_OUTPUT, `workdir=${installed}\n`)
// The builder's subsequent npm invocations must keep using the private loopback registry.
appendFileSync(
  process.env.GITHUB_ENV,
  `NPM_CONFIG_REGISTRY=${registry}\nNPM_CONFIG_CACHE=${join(work, 'consumer-cache')}\n`
)
console.log(
  'PASS: fresh Verdaccio iOS consumer; six native hashes match; signed app uses installed consumer'
)

const captureLog = openSync(join(work, 'app-capture.log'), 'w')
const capture = spawn(process.execPath, [join(addon, 'ci/capture-ios-validation-app.mjs')], {
  detached: true,
  env: { ...process.env, QVAC_IOS_VARIANT: 'candidate' },
  stdio: ['ignore', captureLog, captureLog]
})
capture.unref()
